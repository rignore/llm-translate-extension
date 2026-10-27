// 번역 캐시(설계서 §5.6). 같은 제공자·모델·대상 언어·프롬프트로 같은 문단을 다시 만나면 API 를 부르지 않는다.
// 키는 SHA-256 해시, 값은 번역문과 저장 시각. persistent 는 storage.local, session 은 storage.session.
import type { CacheMode } from '@/shared/settings';

const PREFIX = 'tc:';
const META_KEY = 'tc:meta';
export const MAX_BYTES = 50 * 1024 * 1024;
const PRUNE_TO = 0.8; // 상한을 넘으면 80% 까지 비운다

interface Entry {
  t: string; // 번역문
  ts: number; // 저장 시각
  n: number; // 대략 바이트 수
}

interface Meta {
  bytes: number;
  count: number;
}

export interface CacheStats {
  count: number;
  bytes: number;
  maxBytes: number;
}

export interface CacheScope {
  providerId: string;
  model: string;
  targetLang: string;
  promptTemplate: string;
  glossary: string;
}

type Area = Browser.storage.StorageArea;

function area(mode: CacheMode): Area | null {
  if (mode === 'persistent') return browser.storage.local;
  if (mode === 'session') return browser.storage.session;
  return null;
}

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 프롬프트 부분은 한 번만 해시해 두고 문단마다 재사용한다. */
export class TranslationCache {
  private scopeHash: Promise<string>;

  constructor(
    private mode: CacheMode,
    scope: CacheScope,
  ) {
    this.scopeHash = sha256Hex(
      [scope.providerId, scope.model, scope.targetLang, scope.promptTemplate, scope.glossary].join('\u0000'),
    );
  }

  get enabled(): boolean {
    return this.mode !== 'off';
  }

  private async key(text: string): Promise<string> {
    return PREFIX + (await sha256Hex((await this.scopeHash) + '\u0000' + text));
  }

  /** 여러 문단을 한 번에 조회. 없는 문단은 결과에 없다. */
  async getMany(texts: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const store = area(this.mode);
    if (!store || texts.length === 0) return out;
    const keys = await Promise.all(texts.map((t) => this.key(t)));
    const raw = await store.get(keys);
    keys.forEach((k, i) => {
      const e = raw[k] as Entry | undefined;
      if (e?.t) out.set(texts[i]!, e.t);
    });
    return out;
  }

  async setMany(pairs: { text: string; translation: string }[]): Promise<void> {
    const store = area(this.mode);
    if (!store || pairs.length === 0) return;
    const items: Record<string, Entry> = {};
    let added = 0;
    let addedBytes = 0;
    for (const p of pairs) {
      const k = await this.key(p.text);
      const n = (p.translation.length + k.length) * 2 + 32;
      items[k] = { t: p.translation, ts: Date.now(), n };
      added += 1;
      addedBytes += n;
    }
    await store.set(items);
    const meta = await readMeta(store);
    meta.count += added;
    meta.bytes += addedBytes;
    await store.set({ [META_KEY]: meta });
    if (this.mode === 'persistent' && meta.bytes > MAX_BYTES) await prune(store);
  }
}

async function readMeta(store: Area): Promise<Meta> {
  const raw = await store.get(META_KEY);
  return (raw[META_KEY] as Meta | undefined) ?? { bytes: 0, count: 0 };
}

/** 오래된 항목부터 지워 상한의 80% 아래로 만든다. 메타는 실제 항목으로 다시 센다. */
export async function prune(store: Area = browser.storage.local, maxBytes = MAX_BYTES): Promise<void> {
  const all = await store.get(null);
  const entries = Object.entries(all)
    .filter(([k]) => k.startsWith(PREFIX) && k !== META_KEY)
    .map(([k, v]) => [k, v as Entry] as const)
    .sort((a, b) => a[1].ts - b[1].ts);
  let bytes = entries.reduce((s, [, e]) => s + (e.n ?? 0), 0);
  const remove: string[] = [];
  for (const [k, e] of entries) {
    if (bytes <= maxBytes * PRUNE_TO) break;
    remove.push(k);
    bytes -= e.n ?? 0;
  }
  if (remove.length > 0) await store.remove(remove);
  await store.set({ [META_KEY]: { bytes, count: entries.length - remove.length } satisfies Meta });
}

export async function cacheStats(): Promise<{ persistent: CacheStats; session: CacheStats }> {
  const [l, s] = await Promise.all([readMeta(browser.storage.local), readMeta(browser.storage.session)]);
  return {
    persistent: { count: l.count, bytes: l.bytes, maxBytes: MAX_BYTES },
    session: { count: s.count, bytes: s.bytes, maxBytes: MAX_BYTES },
  };
}

export async function clearCache(): Promise<void> {
  for (const store of [browser.storage.local, browser.storage.session]) {
    const all = await store.get(null);
    const keys = Object.keys(all).filter((k) => k.startsWith(PREFIX));
    if (keys.length > 0) await store.remove(keys);
  }
}
