// 사용량 기록(설계서 §5.9 ⑤). 제공자가 돌려준 토큰 수를 달·제공자·모델별로 더해 둔다.
// 비용은 단가표가 있는 모델만 추정한다. 단가는 2026-10 기준 공개 단가이며, 바뀌면 PRICE_TABLE 을 고친다.

export interface UsageEntry {
  requests: number;
  inputTokens: number;
  outputTokens: number;
}

/** { "2026-10": { "anthropic-default": { "claude-opus-5-5": UsageEntry } } } */
export type UsageByMonth = Record<string, Record<string, Record<string, UsageEntry>>>;

const KEY = 'usage';
const KEEP_MONTHS = 6;

/** 모델 id 접두어 → 입력/출력 100만 토큰당 달러. */
export const PRICE_TABLE: { prefix: string; input: number; output: number }[] = [
  { prefix: 'claude-fable-5-1', input: 10, output: 50 },
  { prefix: 'claude-fable-5', input: 10, output: 50 },
  { prefix: 'claude-opus-5-5', input: 4, output: 20 },
  { prefix: 'claude-opus-5', input: 5, output: 25 },
  { prefix: 'claude-opus-4', input: 5, output: 25 },
  { prefix: 'claude-sonnet-5-5', input: 2, output: 10 },
  { prefix: 'claude-sonnet-5', input: 2, output: 10 },
  { prefix: 'claude-sonnet-4-6', input: 3, output: 15 },
  { prefix: 'claude-haiku-5-5', input: 0.1, output: 0.5 },
  { prefix: 'claude-haiku-4-5', input: 1, output: 5 },
];

export function monthKey(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function estimateCostUsd(model: string, e: UsageEntry): number | null {
  const row = PRICE_TABLE.find((r) => model.startsWith(r.prefix));
  if (!row) return null;
  return (e.inputTokens / 1e6) * row.input + (e.outputTokens / 1e6) * row.output;
}

export async function loadUsage(): Promise<UsageByMonth> {
  const raw = await browser.storage.local.get(KEY);
  return (raw[KEY] as UsageByMonth | undefined) ?? {};
}

let writeChain: Promise<unknown> = Promise.resolve();

/** 동시 배치가 같은 달·모델에 더할 때 덮어쓰지 않도록 직렬로 쓴다. */
export function recordUsage(providerId: string, model: string, inputTokens: number, outputTokens: number): Promise<void> {
  const run = async () => {
    const all = await loadUsage();
    const m = monthKey();
    const entry = ((all[m] ??= {})[providerId] ??= {})[model] ?? { requests: 0, inputTokens: 0, outputTokens: 0 };
    entry.requests += 1;
    entry.inputTokens += inputTokens;
    entry.outputTokens += outputTokens;
    all[m]![providerId]![model] = entry;
    for (const k of Object.keys(all).sort().slice(0, -KEEP_MONTHS)) delete all[k];
    await browser.storage.local.set({ [KEY]: all });
  };
  const next = writeChain.then(run, run);
  writeChain = next.catch(() => undefined);
  return next;
}

export async function clearUsage(): Promise<void> {
  await browser.storage.local.remove(KEY);
}
