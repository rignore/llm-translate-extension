// Scheduler(설계서 §5.3). 탭별 큐를 들고 문단을 배치로 묶어 제공자에 보내고,
// 동시 요청 수·초당 요청 수·재시도·취소를 관리한다. 결과는 배치 단위로 포트에 바로 돌려준다.
import type { FailedBlock, PortMessageFromWorker, TranslateBlock } from '@/shared/messages';
import type { Settings } from '@/shared/settings';
import { TranslationCache } from './cache';
import { recordUsage } from './usage';
import { buildSystemPrompt } from './prompt';
import { ProviderError, type Provider } from './providers/types';
import { validateBatch } from './validator';
import { effectiveConcurrency } from '@/shared/presets';

interface Queued extends TranslateBlock {
  /** true 면 다른 문단과 묶지 않고 혼자 보낸다(검증 실패 후 재요청). */
  single: boolean;
  /** 혼자 보낸 뒤에도 실패하면 그만둔다. */
  retried: boolean;
}

interface Job {
  tabId: number;
  post: (m: PortMessageFromWorker) => void;
  settings: Settings;
  provider: Provider;
  cache: TranslationCache;
  targetLang: string;
  pageTitle: string;
  queue: Queued[];
  inFlight: number;
  done: number;
  failed: number;
  cached: number;
  abort: AbortController;
  /** 키·모델 오류처럼 다시 보내도 소용없는 상태. 남은 큐를 전부 실패 처리한다. */
  halted?: string;
}

const MAX_RETRIES = 3;

/** 자동 크기 조절로 키울 수 있는 배치 한 개의 상한. 너무 크면 한 배치가 오래 걸리고 실패했을 때 다시 보낼 양이 커진다. */
export const ADAPTIVE_MAX_CHARS = 4500;
export const ADAPTIVE_MAX_ITEMS = 60;

/**
 * 배치 한 개의 글자 수·문단 수 상한.
 * 「페이지 전체를 바로 번역」(adaptive)이면 남은 글을 빈 동시 처리 칸 수로 나눠, 한 차례에 끝나도록 배치를 키운다.
 * LLM 은 번역문을 앞에서부터 차례로 쓰므로, 칸 수보다 배치가 많아 두 차례로 나뉘면 CLI 기동·첫 토큰 대기를 한 번 더 치른다.
 * 실측(18,000자 페이지, 동시 6, 로컬 브리지 haiku, 확장 전체 경로): 전체 완료 평균 23.3초 → 13.7초.
 * 대신 첫 문단이 보이는 시점은 평균 7.7초 → 10.1초로 늦다. 동시에 돌면 작은 배치도 큰 배치만큼 걸려서
 * 첫 배치만 작게 두는 것은 효과가 없었다(1,381자 배치 11.0초, 3,400자 배치 10.4초). 그래서 고르게 나눈다.
 * 한 배치로 통째로 보내면 오히려 느리다(18,000자×1 37.1초).
 */
export function batchLimits(o: {
  remainingChars: number;
  remainingItems: number;
  freeSlots: number;
  baseChars: number;
  baseItems: number;
  adaptive: boolean;
}): { chars: number; items: number } {
  if (!o.adaptive) return { chars: o.baseChars, items: o.baseItems };
  const slots = Math.max(1, o.freeSlots);
  const capChars = Math.max(ADAPTIVE_MAX_CHARS, o.baseChars);
  const capItems = Math.max(ADAPTIVE_MAX_ITEMS, o.baseItems);
  return {
    chars: Math.min(capChars, Math.max(o.baseChars, Math.ceil(o.remainingChars / slots))),
    items: Math.min(capItems, Math.max(o.baseItems, Math.ceil(o.remainingItems / slots))),
  };
}
const BACKOFF_MS = [1000, 2000, 4000];

/** 초당 요청 수 상한. 최근 1초 안의 요청 시각을 들고 있다가 자리가 날 때까지 기다린다. */
class RateLimiter {
  private stamps: number[] = [];
  constructor(private perSecond: number) {}
  async acquire(signal: AbortSignal) {
    for (;;) {
      const now = Date.now();
      this.stamps = this.stamps.filter((t) => now - t < 1000);
      if (this.stamps.length < this.perSecond) {
        this.stamps.push(now);
        return;
      }
      await sleep((this.stamps[0] ?? now) + 1000 - now, signal);
    }
  }
}

export class Scheduler {
  private jobs = new Map<number, Job>();
  private limiters = new Map<string, RateLimiter>();

  constructor(private resolveProvider: (settings: Settings) => Promise<Provider>) {}

  async enqueue(
    tabId: number,
    post: Job['post'],
    settings: Settings,
    req: { targetLang: string; pageTitle: string; blocks: TranslateBlock[] },
  ) {
    let job = this.jobs.get(tabId);
    if (!job) {
      let provider: Provider;
      try {
        provider = await this.resolveProvider(settings);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        post({ type: 'error', message });
        post({ type: 'translate.result', results: [], failed: req.blocks.map((b) => ({ id: b.id, reason: message })) });
        return;
      }
      const cache = new TranslationCache(settings.cacheMode, {
        providerId: provider.config.id,
        model: provider.config.model,
        targetLang: req.targetLang,
        promptTemplate: settings.promptTemplate,
        glossary: settings.glossary,
      });
      job = {
        tabId, post, settings, provider, cache,
        targetLang: req.targetLang, pageTitle: req.pageTitle,
        queue: [], inFlight: 0, done: 0, failed: 0, cached: 0,
        abort: new AbortController(),
      };
      this.jobs.set(tabId, job);
    }
    job.post = post;
    job.pageTitle = req.pageTitle;
    if (job.halted) {
      post({ type: 'translate.result', results: [], failed: req.blocks.map((b) => ({ id: b.id, reason: job!.halted! })) });
      return;
    }
    // 캐시에 있는 문단은 API 를 부르지 않고 바로 돌려준다.
    const hits = await job.cache.getMany(req.blocks.map((b) => b.text));
    const results: TranslateBlock[] = [];
    for (const b of req.blocks) {
      const hit = hits.get(b.text);
      if (hit !== undefined) results.push({ id: b.id, text: hit });
      else job.queue.push({ ...b, single: false, retried: false });
    }
    if (results.length > 0) {
      job.cached += results.length;
      job.done += results.length;
      post({ type: 'translate.result', results, failed: [] });
    }
    this.pump(job);
  }

  cancel(tabId: number) {
    const job = this.jobs.get(tabId);
    if (!job) return;
    job.abort.abort();
    job.queue = [];
    this.jobs.delete(tabId);
  }

  private pump(job: Job) {
    const concurrency = effectiveConcurrency(job.provider.config, job.settings.concurrency);
    while (job.inFlight < concurrency && job.queue.length > 0) {
      const batch = this.takeBatch(job, concurrency - job.inFlight);
      job.inFlight += 1;
      void this.runBatch(job, batch).finally(() => {
        job.inFlight -= 1;
        this.progress(job);
        if (this.jobs.get(job.tabId) === job) this.pump(job);
      });
    }
    this.progress(job);
  }

  /** 큐 앞에서부터 인접한 문단을 글자 수·개수 상한까지 묶는다. single 문단은 혼자 간다. */
  private takeBatch(job: Job, freeSlots: number): Queued[] {
    const { chars: batchMaxChars, items: batchMaxItems } = batchLimits({
      remainingChars: job.queue.reduce((n, q) => n + q.text.length, 0),
      remainingItems: job.queue.length,
      freeSlots,
      baseChars: job.settings.batchMaxChars,
      baseItems: job.settings.batchMaxItems,
      adaptive: job.settings.eagerTranslate,
    });
    const first = job.queue.shift()!;
    const batch = [first];
    if (first.single) return batch;
    let chars = first.text.length;
    while (job.queue.length > 0 && batch.length < batchMaxItems) {
      const next = job.queue[0]!;
      if (next.single || chars + next.text.length > batchMaxChars) break;
      batch.push(job.queue.shift()!);
      chars += next.text.length;
    }
    return batch;
  }

  private async runBatch(job: Job, batch: Queued[]) {
    const signal = job.abort.signal;
    const systemPrompt = buildSystemPrompt(job.settings, job.targetLang, { pageTitle: job.pageTitle });
    const limiter = this.limiter(job);
    let attempt = 0;
    for (;;) {
      if (signal.aborted) return;
      try {
        await limiter.acquire(signal);
        const res = await job.provider.translateBatch({ systemPrompt, items: batch.map(({ id, text }) => ({ id, text })) }, signal);
        if (res.usage) {
          void recordUsage(job.provider.config.id, job.provider.config.model, res.usage.inputTokens, res.usage.outputTokens).catch(() => {});
        }
        const { ok, bad } = validateBatch(batch, res.items);
        const failed: FailedBlock[] = [];
        const requeue: Queued[] = [];
        for (const b of bad) {
          const q = batch.find((x) => x.id === b.id);
          if (!q) continue;
          if (!q.retried) requeue.push({ ...q, single: true, retried: true });
          else failed.push({ id: b.id, reason: b.reason });
        }
        job.done += ok.length;
        job.failed += failed.length;
        job.post({ type: 'translate.result', results: ok, failed });
        if (ok.length > 0) {
          const byId = new Map(batch.map((b) => [b.id, b.text]));
          void job.cache.setMany(ok.map((o) => ({ text: byId.get(o.id)!, translation: o.text }))).catch(() => {});
        }
        if (requeue.length > 0) {
          job.queue.unshift(...requeue);
        }
        return;
      } catch (e) {
        if (signal.aborted) return;
        const err = e instanceof ProviderError ? e : new ProviderError(String(e), 'unknown');
        if (err.kind === 'aborted') return;
        if (err.retryable && attempt < MAX_RETRIES) {
          const wait = err.retryAfterMs ?? (BACKOFF_MS[attempt] ?? 4000) + Math.random() * 500;
          attempt += 1;
          await sleep(wait, signal);
          continue;
        }
        if (err.kind === 'truncated' && batch.length > 1) {
          // 출력이 잘렸으면 배치를 반으로 쪼개 앞에 다시 넣는다.
          const mid = Math.ceil(batch.length / 2);
          job.queue.unshift(...batch.slice(0, mid), ...batch.slice(mid));
          return;
        }
        if (err.kind === 'auth' || err.kind === 'not-found') {
          job.halted = err.message;
          job.post({ type: 'error', message: err.message });
          const rest = job.queue.splice(0);
          job.failed += batch.length + rest.length;
          job.post({
            type: 'translate.result',
            results: [],
            failed: [...batch, ...rest].map((b) => ({ id: b.id, reason: err.message })),
          });
          return;
        }
        job.failed += batch.length;
        job.post({ type: 'translate.result', results: [], failed: batch.map((b) => ({ id: b.id, reason: err.message })) });
        return;
      }
    }
  }

  private limiter(job: Job): RateLimiter {
    const key = job.provider.config.id;
    let l = this.limiters.get(key);
    if (!l) {
      l = new RateLimiter(job.settings.requestsPerSecond);
      this.limiters.set(key, l);
    }
    return l;
  }

  private progress(job: Job) {
    job.post({
      type: 'translate.progress',
      progress: { queued: job.queue.length, inFlight: job.inFlight, done: job.done, failed: job.failed, cached: job.cached },
    });
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (ms <= 0 || signal.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      signal.removeEventListener('abort', done);
      clearTimeout(t);
      resolve();
    }
    signal.addEventListener('abort', done);
  });
}
