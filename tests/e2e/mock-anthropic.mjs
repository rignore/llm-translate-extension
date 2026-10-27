// Anthropic Messages API 흉내. 번역 대신 "[KO] " 를 앞에 붙여 돌려준다(번호 태그는 그대로).
// GET /fixtures/* 로 샘플 페이지도 함께 제공한다.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/** dropTagsWhen(item, batchSize) 가 true 면 그 항목의 번호 태그를 떼고 돌려준다(검증 실패 시나리오). */
export function startMock({ dropTagsWhen = () => false, status401 = false } = {}) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    if (req.method === 'GET' && req.url?.startsWith('/fixtures/')) {
      const file = path.join(here, 'fixtures', path.basename(req.url));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(await readFile(file));
      return;
    }
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'claude-opus-5-5', type: 'model' }], has_more: false }));
      return;
    }
    if (req.method === 'POST' && req.url === '/v1/messages') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const parsed = JSON.parse(body);
      calls.push({ headers: req.headers, body: parsed });
      if (status401) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }));
        return;
      }
      const user = parsed.messages?.[0]?.content ?? '';
      let items = [];
      try {
        items = JSON.parse(user).items ?? [];
      } catch {
        // 연결 테스트처럼 JSON 이 아닌 요청
      }
      const text =
        items.length > 0
          ? JSON.stringify({
              items: items.map((it) => ({
                id: it.id,
                text: dropTagsWhen(it, items.length) ? '[KO] ' + it.text.replace(/<\/?\d+\/?>/g, '') : '[KO] ' + it.text,
              })),
            })
          : '안녕, 세계.';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'msg_mock',
          type: 'message',
          role: 'assistant',
          model: parsed.model,
          content: [{ type: 'text', text }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 100, output_tokens: 50 },
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ url: `http://127.0.0.1:${port}`, calls, close: () => new Promise((r) => server.close(r)) });
    });
  });
}
