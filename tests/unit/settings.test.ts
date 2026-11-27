import { beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { DEFAULT_SETTINGS, loadSettings } from '@/shared/settings';

describe('「페이지 전체를 바로 번역」 기본값', () => {
  beforeEach(() => fakeBrowser.reset());
  it('새로 설치하면 켜져 있다', async () => {
    expect(DEFAULT_SETTINGS.eagerTranslate).toBe(true);
    expect((await loadSettings()).eagerTranslate).toBe(true);
  });
  it('이 항목이 생기기 전에 저장한 설정도 켜진 값으로 읽는다', async () => {
    const { eagerTranslate: _omit, ...old } = DEFAULT_SETTINGS;
    await fakeBrowser.storage.local.set({ settings: old });
    expect((await loadSettings()).eagerTranslate).toBe(true);
  });
  it('사용자가 끈 값은 유지한다', async () => {
    await fakeBrowser.storage.local.set({ settings: { ...DEFAULT_SETTINGS, eagerTranslate: false } });
    expect((await loadSettings()).eagerTranslate).toBe(false);
  });
});
