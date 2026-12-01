#!/usr/bin/env node
// 로컬 브리지: Claude Code(claude -p)·Codex(codex exec) 구독 CLI 를 OpenAI 호환 /v1/chat/completions 로 감싼다.
// 확장은 이 서버를 「OpenAI 호환 제공자」(base URL http://127.0.0.1:8787/v1, 키 없음)로 등록해 쓴다.
//
//   node tools/bridge/server.mjs [--port 8787] [--concurrency 6] [--timeout 180000]
//                                [--claude-cmd claude] [--codex-cmd codex]
//
// 모델 이름 규약:  claude-code | claude-code:<모델별칭>   예) claude-code:haiku
//                  codex       | codex:<모델명>           예) codex:gpt-5-codex
// 127.0.0.1 에만 바인딩한다. 같은 PC 의 브라우저 확장만 부를 수 있다.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const args = parseArgs(process.argv.slice(2));
const PORT = Number(args.port ?? process.env.LLMT_BRIDGE_PORT ?? 8787);
// CLI 를 띄우는 데 2~3초가 들어 배치 하나가 5초 안팎이다. 동시 6개면 동시 2개보다 약 3배 빠르다(실측 9,000자 18.1초 → 6.1초).
const CONCURRENCY = Number(args.concurrency ?? 6);
const TIMEOUT_MS = Number(args.timeout ?? 180_000);
const CLAUDE_CMD = args['claude-cmd'] ?? process.env.LLMT_CLAUDE_CMD ?? 'claude';
const CODEX_CMD = args['codex-cmd'] ?? process.env.LLMT_CODEX_CMD ?? 'codex';
const CODEX_DEFAULT_MODEL = args['codex-model'] ?? process.env.LLMT_CODEX_MODEL ?? '';

const MODELS = ['claude-code', 'claude-code:haiku', 'claude-code:sonnet', 'claude-code:opus', 'codex', 'codex:gpt-5-codex', 'codex:gpt-5.1-codex-mini'];

// ---------- 요청 로그 ----------
// 서버로 띄웠을 때만 요청마다 한 줄씩 남긴다(자동 실행이면 ~/Library/Logs/llm-translate-bridge.log).
// 번역이 멈춘 듯 보일 때 어느 요청이 대기·지연·실패했는지 이 줄로 확인한다. 번역할 글 내용은 남기지 않는다.
// 아래 isMain 블록이 켜므로 그보다 먼저 선언해야 한다.
let logRequests = false;

// ---------- 동시 실행 제한 ----------
let running = 0;
const waiting = [];
function acquire() {
  if (running < CONCURRENCY) {
    running += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => waiting.push(resolve));
}
function release() {
  const next = waiting.shift();
  if (next) next();
  else running -= 1;
}

// ---------- HTTP ----------
const server = http.createServer(async (req, res) => {
  const json = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*' });
    res.end(JSON.stringify(body));
  };
  try {
    if (req.method === 'OPTIONS') return json(204, {});
    if (req.method === 'GET' && (req.url === '/v1/models' || req.url === '/v1/models/')) {
      return json(200, { object: 'list', data: MODELS.map((id) => ({ id, object: 'model', owned_by: 'local-bridge' })) });
    }
    if (req.method === 'GET' && req.url === '/healthz') return json(200, { ok: true, running, waiting: waiting.length });
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      let body = '';
      for await (const chunk of req) body += chunk;
      let parsed;
      try {
        parsed = JSON.parse(body);
      } catch {
        return json(400, { error: { message: 'JSON 본문이 아닙니다.', type: 'invalid_request_error' } });
      }
      const result = await handleChat(parsed);
      return json(result.status, result.body);
    }
    return json(404, { error: { message: `알 수 없는 경로: ${req.method} ${req.url}`, type: 'invalid_request_error' } });
  } catch (e) {
    return json(500, { error: { message: e instanceof Error ? e.message : String(e), type: 'server_error' } });
  }
});

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  logRequests = true;
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`[llmt-bridge] http://127.0.0.1:${PORT}/v1  (동시 ${CONCURRENCY}, 제한 ${TIMEOUT_MS / 1000}s)`);
    console.log(`[llmt-bridge] 확장 옵션에서 제공자 추가 → 「Claude Code (로컬 브리지)」 또는 「Codex (로컬 브리지)」`);
  });
}
export { server };

// ---------- 요청 처리 ----------

function logLine(fields) {
  if (!logRequests) return;
  const t = new Date().toLocaleString('sv-SE'); // 로컬 시각 YYYY-MM-DD HH:MM:SS
  console.log(`[llmt-bridge] ${t} ${Object.entries(fields).map(([k, v]) => `${k}=${v}`).join(' ')}`);
}
export async function handleChat(body, deps = { runClaude, runCodex }) {
  const model = String(body.model ?? 'claude-code');
  const [backend, ...rest] = model.split(':');
  const sub = rest.join(':');
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const system = messages.filter((m) => m.role === 'system').map((m) => textOf(m.content)).join('\n\n');
  const user = messages.filter((m) => m.role === 'user').map((m) => textOf(m.content)).join('\n\n');
  if (!user) return { status: 400, body: { error: { message: 'user 메시지가 없습니다.', type: 'invalid_request_error' } } };
  const schema = body.response_format?.type === 'json_schema' ? body.response_format.json_schema?.schema : undefined;
  const wantJson = body.response_format?.type === 'json_schema' || body.response_format?.type === 'json_object';

  const queuedAt = Date.now();
  await acquire();
  const started = Date.now();
  const base = { model, chars: user.length, waited: `${((started - queuedAt) / 1000).toFixed(1)}s` };
  let outcome = { result: 'error' };
  try {
    let out;
    if (backend === 'claude-code') out = await deps.runClaude({ system, user, schema, model: sub || undefined });
    else if (backend === 'codex') out = await deps.runCodex({ system, user, schema, wantJson, model: sub || CODEX_DEFAULT_MODEL || undefined });
    else return { status: 404, body: { error: { message: `모델 ${model} 을 모릅니다. claude-code 또는 codex 로 시작해야 합니다.`, type: 'invalid_request_error', code: 'model_not_found' } } };
    if (out.error) {
      outcome = { result: `fail(${out.status ?? 502})`, error: JSON.stringify(out.error.slice(0, 160)) };
      return { status: out.status ?? 502, body: { error: { message: out.error, type: 'backend_error' } } };
    }
    outcome = { result: 'ok', outTokens: out.outputTokens ?? 0 };
    return {
      status: 200,
      body: {
        id: `chatcmpl-bridge-${Date.now()}`,
        object: 'chat.completion',
        created: Math.floor(started / 1000),
        model,
        choices: [{ index: 0, message: { role: 'assistant', content: out.text }, finish_reason: 'stop' }],
        usage: { prompt_tokens: out.inputTokens ?? 0, completion_tokens: out.outputTokens ?? 0, total_tokens: (out.inputTokens ?? 0) + (out.outputTokens ?? 0) },
      },
    };
  } finally {
    release();
    logLine({ ...base, took: `${((Date.now() - started) / 1000).toFixed(1)}s`, ...outcome, running, queued: waiting.length });
  }
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (typeof c === 'string' ? c : c?.text ?? '')).join('');
  return '';
}

// ---------- Claude Code ----------
// 도구·MCP·세션 저장·사용자 설정을 모두 끄고, 빈 임시 폴더에서 실행해 CLAUDE.md 가 끼어들지 않게 한다.
export async function runClaude({ system, user, schema, model }) {
  const dir = await mkdtemp(path.join(tmpdir(), 'llmt-claude-'));
  try {
    const argv = [
      '-p', user,
      '--output-format', 'json',
      '--tools', '',
      '--max-turns', '1',
      '--no-session-persistence',
      '--setting-sources', '',
      '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
    ];
    if (system) argv.push('--system-prompt', system);
    if (schema) argv.push('--json-schema', JSON.stringify(schema));
    if (model) argv.push('--model', model);
    const { code, stdout, stderr, timedOut } = await run(CLAUDE_CMD, argv, dir);
    if (timedOut) return { error: `Claude Code 가 ${TIMEOUT_MS / 1000}초 안에 응답하지 않았습니다.`, status: 504 };
    let parsed;
    try {
      parsed = JSON.parse(stdout.trim().split('\n').filter((l) => l.startsWith('{')).pop() ?? '');
    } catch {
      return { error: `Claude Code 출력을 읽을 수 없습니다(exit ${code}): ${(stderr || stdout).slice(0, 300)}`, status: 502 };
    }
    if (parsed.is_error) {
      const msg = String(parsed.result ?? '');
      if (/authenticate|login|OAuth/i.test(msg)) return { error: `Claude Code 로그인이 필요합니다. 터미널에서 \`claude login\` 을 실행하세요. (${msg})`, status: 400 };
      return { error: `Claude Code 오류: ${msg}`, status: 502 };
    }
    const text = parsed.structured_output !== undefined ? JSON.stringify(parsed.structured_output) : String(parsed.result ?? '');
    return { text, inputTokens: parsed.usage?.input_tokens, outputTokens: parsed.usage?.output_tokens };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ---------- Codex ----------
// exec 는 시스템 프롬프트 플래그가 없어 system 을 프롬프트 앞에 붙인다. 읽기 전용 샌드박스·임시 세션으로 돌린다.
export async function runCodex({ system, user, schema, wantJson, model }) {
  const dir = await mkdtemp(path.join(tmpdir(), 'llmt-codex-'));
  try {
    const lastFile = path.join(dir, 'last.txt');
    const prompt = [system, user].filter(Boolean).join('\n\n');
    const argv = ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '-s', 'read-only', '-C', dir, '-o', lastFile];
    if (model) argv.push('-m', model);
    if (schema) {
      const schemaFile = path.join(dir, 'schema.json');
      await writeFile(schemaFile, JSON.stringify(schema));
      argv.push('--output-schema', schemaFile);
    }
    argv.push(wantJson && !schema ? `${prompt}\n\nRespond with JSON only. No markdown fences.` : prompt);
    const { code, stdout, stderr, timedOut } = await run(CODEX_CMD, argv, dir);
    if (timedOut) return { error: `Codex 가 ${TIMEOUT_MS / 1000}초 안에 응답하지 않았습니다.`, status: 504 };
    const failed = stdout.split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((e) => e?.type === 'turn.failed' || e?.type === 'error');
    let text = '';
    try {
      text = (await readFile(lastFile, 'utf8')).trim();
    } catch {
      text = '';
    }
    if (!text) {
      const msg = failed?.error?.message ?? failed?.message ?? stderr.slice(0, 300) ?? `exit ${code}`;
      if (/model_not_found|not supported/i.test(msg)) return { error: `Codex 모델을 쓸 수 없습니다. 브리지를 --codex-model <모델명> 으로 띄우거나 확장에서 codex:<모델명> 을 고르세요. (${msg.slice(0, 200)})`, status: 400 };
      if (/login|auth/i.test(msg)) return { error: `Codex 로그인이 필요합니다. 터미널에서 \`codex login\` 을 실행하세요. (${msg.slice(0, 200)})`, status: 400 };
      return { error: `Codex 오류: ${msg.slice(0, 300)}`, status: 502 };
    }
    const usage = stdout.split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((e) => e?.type === 'turn.completed')?.usage;
    return { text, inputTokens: usage?.input_tokens, outputTokens: usage?.output_tokens };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function run(cmd, argv, cwd) {
  return new Promise((resolve) => {
    // stdin 을 닫아야 한다. 두 CLI 모두 stdin 이 열려 있으면 추가 입력을 기다리며 멈춘다.
    const child = spawn(cmd, argv, { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NO_COLOR: '1' } });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, TIMEOUT_MS);
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: `${cmd} 를 실행할 수 없습니다: ${e.message}`, timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });
  });
}

function parseArgs(list) {
  const out = {};
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = list[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        out[key] = next;
        i++;
      } else out[key] = 'true';
    }
  }
  return out;
}
