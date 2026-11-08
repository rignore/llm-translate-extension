#!/usr/bin/env node
// codex exec 흉내. 마지막 메시지를 -o 파일에 쓰고 jsonl 이벤트를 stdout 에 낸다.
import { writeFileSync } from 'node:fs';
const argv = process.argv.slice(2);
const get = (flag) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };
const outFile = get('-o');
const model = get('-m');
const prompt = argv[argv.length - 1];
if (model && model.startsWith('bad')) {
  console.log(JSON.stringify({ type: 'turn.failed', error: { message: `The '${model}' model is not supported when using Codex with a ChatGPT account. code: model_not_found` } }));
  process.exit(1);
}
let text = '안녕, 세계.';
const m = prompt.match(/\{"items":.*\}\s*$/s) ?? prompt.match(/\{"items":[\s\S]*?\]\}/);
if (m) {
  try {
    const items = JSON.parse(m[0]).items;
    text = JSON.stringify({ items: items.map((it) => ({ id: it.id, text: '[CX] ' + it.text })) });
  } catch {}
}
console.log(JSON.stringify({ type: 'turn.started' }));
console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } }));
console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 200, output_tokens: 60 } }));
if (outFile) writeFileSync(outFile, text);
