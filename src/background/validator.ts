// 응답 검증기(설계서 §5.4). 요청 id 집합과 번호 태그 서명이 그대로인지 본다.
import { isWellFormed, tagSignature } from '@/shared/tags';

export interface Item {
  id: string;
  text: string;
}

export interface Validation {
  ok: Item[];
  bad: { id: string; reason: string }[];
}

export function validateBatch(request: Item[], response: Item[]): Validation {
  const byId = new Map<string, string>();
  for (const r of response) {
    if (!byId.has(r.id)) byId.set(r.id, r.text);
  }
  const ok: Item[] = [];
  const bad: Validation['bad'] = [];
  for (const req of request) {
    const text = byId.get(req.id);
    if (text === undefined) {
      bad.push({ id: req.id, reason: '응답에 항목이 없음' });
      continue;
    }
    const trimmed = text.trim();
    if (trimmed.length === 0) {
      bad.push({ id: req.id, reason: '빈 번역' });
      continue;
    }
    if (tagSignature(trimmed) !== tagSignature(req.text)) {
      bad.push({ id: req.id, reason: '번호 태그가 보존되지 않음' });
      continue;
    }
    if (!isWellFormed(trimmed)) {
      bad.push({ id: req.id, reason: '번호 태그 짝이 맞지 않음' });
      continue;
    }
    ok.push({ id: req.id, text: trimmed });
  }
  return { ok, bad };
}
