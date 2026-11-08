#!/usr/bin/env node
// claude -p 흉내. 프롬프트의 items 를 "[CC] " 접두어로 돌려준다. --json-schema 가 있으면 structured_output 으로 낸다.
const argv = process.argv.slice(2);
const get = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };
const prompt = get('-p') ?? '';
const system = get('--system-prompt') ?? '';
const hasSchema = argv.includes('--json-schema');
if (process.env.FAKE_CLAUDE_AUTH_FAIL) {
  console.log(JSON.stringify({ type: 'result', is_error: true, result: 'Failed to authenticate: OAuth session expired' }));
  process.exit(1);
}
let out;
try {
  const items = JSON.parse(prompt).items ?? [];
  out = { items: items.map((it) => ({ id: it.id, text: '[CC] ' + it.text })) };
} catch {
  out = null;
}
const base = { type: 'result', is_error: false, usage: { input_tokens: 120, output_tokens: 40 }, system_len: system.length, tools: get('--tools'), model: get('--model') ?? null };
if (out && hasSchema) console.log(JSON.stringify({ ...base, structured_output: out, result: JSON.stringify(out) }));
else if (out) console.log(JSON.stringify({ ...base, result: '```json\n' + JSON.stringify(out) + '\n```' }));
else console.log(JSON.stringify({ ...base, result: '안녕, 세계.' }));
