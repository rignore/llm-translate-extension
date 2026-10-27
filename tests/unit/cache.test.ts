import { beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { TranslationCache, cacheStats, clearCache, prune } from '@/background/cache';

const scope = { providerId: 'p', model: 'm', targetLang: 'ko', promptTemplate: 'T', glossary: '' };

beforeEach(() => {
  fakeBrowser.reset();
});

describe('TranslationCache', () => {
  it('저장한 문단을 같은 범위에서 다시 찾는다', async () => {
    const c = new TranslationCache('persistent', scope);
    await c.setMany([{ text: 'Hello', translation: '안녕' }]);
    const hits = await c.getMany(['Hello', 'Missing']);
    expect(hits.get('Hello')).toBe('안녕');
    expect(hits.has('Missing')).toBe(false);
    const stats = await cacheStats();
    expect(stats.persistent.count).toBe(1);
    expect(stats.persistent.bytes).toBeGreaterThan(0);
  });

  it('모델·언어·프롬프트가 다르면 다른 키다', async () => {
    const a = new TranslationCache('persistent', scope);
    await a.setMany([{ text: 'Hello', translation: '안녕' }]);
    expect((await new TranslationCache('persistent', { ...scope, model: 'x' }).getMany(['Hello'])).size).toBe(0);
    expect((await new TranslationCache('persistent', { ...scope, targetLang: 'ja' }).getMany(['Hello'])).size).toBe(0);
    expect((await new TranslationCache('persistent', { ...scope, promptTemplate: 'U' }).getMany(['Hello'])).size).toBe(0);
    expect((await new TranslationCache('persistent', { ...scope, glossary: 'a = b' }).getMany(['Hello'])).size).toBe(0);
  });

  it('off 모드는 저장도 조회도 하지 않는다', async () => {
    const c = new TranslationCache('off', scope);
    await c.setMany([{ text: 'Hello', translation: '안녕' }]);
    expect((await c.getMany(['Hello'])).size).toBe(0);
    expect(c.enabled).toBe(false);
  });

  it('session 모드는 storage.session 에만 쓴다', async () => {
    const c = new TranslationCache('session', scope);
    await c.setMany([{ text: 'Hello', translation: '안녕' }]);
    expect((await c.getMany(['Hello'])).get('Hello')).toBe('안녕');
    expect((await new TranslationCache('persistent', scope).getMany(['Hello'])).size).toBe(0);
    const stats = await cacheStats();
    expect(stats.session.count).toBe(1);
    expect(stats.persistent.count).toBe(0);
  });

  it('상한을 넘으면 오래된 항목부터 지운다', async () => {
    const c = new TranslationCache('persistent', scope);
    const texts = ['a', 'b', 'c', 'd', 'e'];
    for (const t of texts) {
      await c.setMany([{ text: t, translation: t.repeat(100) }]);
      await new Promise((r) => setTimeout(r, 2));
    }
    const before = await cacheStats();
    await prune(fakeBrowser.storage.local, before.persistent.bytes / 2);
    const after = await cacheStats();
    expect(after.persistent.count).toBeLessThan(5);
    expect(after.persistent.bytes).toBeLessThanOrEqual(before.persistent.bytes / 2);
    const hits = await c.getMany(texts);
    expect(hits.has('e')).toBe(true); // 가장 최근 것은 남는다
    expect(hits.has('a')).toBe(false); // 가장 오래된 것은 지워진다
  });

  it('clearCache 는 캐시 항목만 지우고 설정은 남긴다', async () => {
    await fakeBrowser.storage.local.set({ settings: { keep: true } });
    const c = new TranslationCache('persistent', scope);
    await c.setMany([{ text: 'Hello', translation: '안녕' }]);
    await clearCache();
    expect((await c.getMany(['Hello'])).size).toBe(0);
    expect((await fakeBrowser.storage.local.get('settings')).settings).toEqual({ keep: true });
  });
});
