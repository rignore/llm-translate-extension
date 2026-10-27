// OpenAI Chat Completions 흉내. json_schema 는 400 으로 거부해 어댑터의 하향 경로를 밟게 한다.
import http from 'node:http';

export function startOpenAIMock({ rejectJsonSchema = true } = {}) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const json = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET' && req.url === '/v1/models') {
      if (req.headers.authorization !== 'Bearer sk-openai-test') return json(401, { error: { message: 'bad key' } });
      return json(200, { object: 'list', data: [{ id: 'mock-small' }, { id: 'mock-large' }] });
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const parsed = JSON.parse(body);
      calls.push({ headers: req.headers, body: parsed });
      if (req.headers.authorization !== 'Bearer sk-openai-test') return json(401, { error: { message: 'bad key' } });
      if (rejectJsonSchema && parsed.response_format?.type === 'json_schema') return json(400, { error: { message: "Invalid parameter: 'response_format' of type 'json_schema' is not supported" } });
      const user = parsed.messages.find((m) => m.role === 'user')?.content ?? '';
      let content = '안녕, 세계.';
      try {
        const items = JSON.parse(user).items;
        content = '```json\n' + JSON.stringify({ items: items.map((it) => ({ id: it.id, text: '[OA] ' + it.text })) }) + '\n```';
      } catch {}
      return json(200, {
        id: 'chatcmpl-mock', object: 'chat.completion', model: parsed.model,
        choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 50, completion_tokens: 20 },
      });
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ url: `http://127.0.0.1:${server.address().port}/v1`, calls, close: () => new Promise((r) => server.close(r)) });
    });
  });
}
