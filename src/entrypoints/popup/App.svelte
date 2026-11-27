<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { send, sendToTab, type PageStatus } from '@/shared/messages';
  import type { DisplayMode, Settings, TranslateScope } from '@/shared/settings';
  import { findRule, sitePatternFor } from '@/shared/site-rules';
  import { originPatternOf } from '@/shared/pdf';

  let settings = $state<Settings | null>(null);
  let tabId = $state<number | null>(null);
  let page = $state<PageStatus | null>(null);
  let busy = $state(false);
  let error = $state('');
  let timer: number | null = null;
  let pageUrl = $state('');
  let ruleBusy = $state(false);
  /** 'pdf': 내장 뷰어로 보는 PDF, 'viewer': 이미 확장의 PDF 번역 뷰어 */
  let pdfState = $state<'none' | 'pdf' | 'viewer'>('none');

  const activeProvider = $derived(settings?.providers.find((p) => p.id === settings?.activeProviderId));
  const pending = $derived(page ? page.total - page.done - page.failed : 0);
  const sitePattern = $derived(sitePatternFor(pageUrl));
  const siteRule = $derived(settings && pageUrl ? findRule(settings.siteRules, pageUrl) : undefined);
  const alwaysOn = $derived(siteRule?.mode === 'always');

  onMount(async () => {
    settings = await send({ type: 'settings.get' });
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) throw new Error('현재 탭을 찾을 수 없습니다.');
      tabId = tab.id;
      pageUrl = tab.url ?? '';
      const pdf = await send({ type: 'pdf.detect', tabId });
      if (pdf.pdf || pdf.viewer) {
        pdfState = pdf.pdf ? 'pdf' : 'viewer';
        return;
      }
      const res = await send({ type: 'page.inject', tabId });
      if (!res.ok) throw new Error(res.message ?? '이 페이지에는 접근할 수 없습니다.');
      await refresh();
      timer = window.setInterval(refresh, 600);
    } catch (e) {
      error = describe(e);
    }
  });

  onDestroy(() => {
    if (timer) clearInterval(timer);
  });

  async function refresh() {
    if (tabId === null) return;
    try {
      page = await sendToTab(tabId, { type: 'page.status' });
    } catch (e) {
      error = describe(e);
    }
  }

  async function translate(scope: TranslateScope) {
    if (tabId === null) return;
    busy = true;
    error = '';
    try {
      page = await sendToTab(tabId, { type: 'page.translate', scope });
    } catch (e) {
      error = describe(e);
    } finally {
      busy = false;
    }
  }

  async function restore() {
    if (tabId === null) return;
    page = await sendToTab(tabId, { type: 'page.restore' });
  }

  async function setMode(mode: DisplayMode) {
    if (tabId === null) return;
    page = await sendToTab(tabId, { type: 'page.setMode', mode });
  }

  function describe(e: unknown): string {
    const m = e instanceof Error ? e.message : String(e);
    if (m.includes('Cannot access') || m.includes('chrome://') || m.includes('Receiving end'))
      return '이 페이지에는 접근할 수 없습니다(브라우저 내부 페이지·웹스토어 등).';
    return m;
  }

  /** 「이 사이트 항상 번역」: 호스트 권한을 요청하고 규칙을 넣은 뒤 자동 주입 스크립트를 등록한다. 팝업 클릭이 사용자 동작이라 권한 창이 뜬다. */
  async function toggleAlways() {
    if (!settings || !sitePattern) return;
    ruleBusy = true;
    error = '';
    try {
      if (alwaysOn) {
        settings.siteRules = settings.siteRules.filter((r) => r.match !== sitePattern);
      } else {
        const granted = (await browser.permissions.contains({ origins: [sitePattern] })) || (await browser.permissions.request({ origins: [sitePattern] }));
        if (!granted) throw new Error('사이트 접근 권한을 허용해야 자동 번역이 됩니다.');
        settings.siteRules = [...settings.siteRules.filter((r) => r.match !== sitePattern), { match: sitePattern, mode: 'always' }];
      }
      await send({ type: 'settings.set', settings: $state.snapshot(settings) });
      await send({ type: 'siteRules.sync' });
    } catch (e) {
      error = describe(e);
    } finally {
      ruleBusy = false;
    }
  }

  /** 제공자를 바꾸면 저장하고, 번역 중이면 「원문 보기」 뒤 다시 번역해야 새 제공자가 쓰인다. */
  async function switchProvider() {
    if (!settings) return;
    await send({ type: 'settings.set', settings: $state.snapshot(settings) });
  }

  /** PDF 를 확장의 번역 뷰어로 다시 연다. 뷰어가 PDF 를 내려받으려면 그 사이트 접근 권한이 필요해 여기서(사용자 클릭 안에서) 요청한다. */
  async function openPdf() {
    if (tabId === null) return;
    busy = true;
    error = '';
    try {
      const pattern = originPatternOf(pageUrl);
      if (pattern && !(await browser.permissions.contains({ origins: [pattern] }))) {
        // 거절해도 뷰어는 열고, 뷰어가 권한 버튼을 다시 보여 준다.
        await browser.permissions.request({ origins: [pattern] }).catch(() => false);
      }
      await send({ type: 'pdf.open', tabId });
      window.close();
    } catch (e) {
      error = describe(e);
    } finally {
      busy = false;
    }
  }

  function openOptions() {
    browser.runtime.openOptionsPage();
  }
</script>

<main>
  <h1>LLM Translate</h1>
  {#if settings}
    {#if settings.providers.length > 1}
      <select class="provider" bind:value={settings.activeProviderId} onchange={switchProvider} aria-label="제공자">
        {#each settings.providers as p (p.id)}
          <option value={p.id}>{p.name} · {p.model}</option>
        {/each}
      </select>
      <p class="meta">대상 언어 {settings.targetLang}</p>
    {:else}
      <p class="meta">{activeProvider?.name ?? '제공자 없음'} · {activeProvider?.model ?? '-'} · 대상 언어 {settings.targetLang}</p>
    {/if}
  {/if}

  {#if pdfState === 'pdf'}
    <p class="status">PDF 문서입니다. 크롬의 PDF 화면에서는 바로 번역할 수 없어 번역 뷰어로 다시 엽니다.</p>
    <button class="primary" onclick={openPdf} disabled={busy}>{busy ? '여는 중…' : 'PDF 번역 뷰어로 열기'}</button>
    <p class="hint">원문 페이지 옆에 문단별 번역을 보여 줍니다. 처음 한 번은 이 사이트에서 PDF 를 내려받을 권한을 묻습니다.</p>
    {#if error}<p class="status error">{error}</p>{/if}
  {:else if pdfState === 'viewer'}
    <p class="status">PDF 번역 뷰어입니다. 화면 위쪽 막대에서 진행 상황과 보기 방식을 바꿀 수 있습니다.</p>
  {:else if error}
    <p class="status error">{error}</p>
  {:else if page?.blocked}
    <p class="status">{page.blocked}</p>
    <p class="hint">옵션의 「사이트 규칙」에서 바꿀 수 있습니다.</p>
  {:else if page?.active}
    <p class="status">
      {#if pending > 0}번역 중 {page.done}/{page.total}{:else}번역 완료 {page.done}{/if}
      {#if page.failed > 0} · 실패 {page.failed}{/if}
    </p>
    <div class="row">
      <button class:on={page.mode === 'bilingual'} onclick={() => setMode('bilingual')}>병기</button>
      <button class:on={page.mode === 'translation-only'} onclick={() => setMode('translation-only')}>번역문만</button>
    </div>
    <button onclick={() => translate('full')} disabled={busy}>전체 페이지까지 번역</button>
    <button class="primary" onclick={restore}>원문 보기</button>
  {:else}
    <button class="primary" onclick={() => translate('main')} disabled={busy || tabId === null}>
      {busy ? '시작 중…' : '이 페이지 번역'}
    </button>
    <button onclick={() => translate('full')} disabled={busy || tabId === null}>전체 페이지 번역</button>
    <p class="hint">기본은 본문 영역만 번역합니다. 메뉴·사이드바까지 번역하려면 전체 페이지를 고르세요.</p>
  {/if}

  {#if sitePattern && !page?.blocked && pdfState === 'none'}
    <label class="always"><input type="checkbox" checked={alwaysOn} disabled={ruleBusy} onchange={toggleAlways} /> 이 사이트는 항상 번역</label>
  {/if}
  <button class="link" onclick={openOptions}>옵션 열기</button>
</main>

<style>
  main { display: flex; flex-direction: column; gap: 10px; }
  h1 { font-size: 15px; margin: 0; }
  .meta, .hint { margin: 0; font-size: 12px; color: var(--muted); }
  .status { margin: 0; font-size: 12px; }
  .status.error { color: var(--danger); }
  .row { display: flex; gap: 6px; }
  .row button { flex: 1; }
  select.provider { font: inherit; padding: 6px 8px; border-radius: 6px; border: 1px solid var(--border); background: var(--bg); color: var(--fg); }
  button.on { border-color: var(--accent); color: var(--accent); }
  .always { display: flex; align-items: center; gap: 6px; font-size: 12px; }
</style>
