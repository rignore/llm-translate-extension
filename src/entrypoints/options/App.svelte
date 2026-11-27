<script lang="ts">
  import { onMount } from 'svelte';
  import { send, type ProviderTestResult } from '@/shared/messages';
  import { parseKeyInput, type KeyStatus, type ProviderConfig, type Settings } from '@/shared/settings';
  import { DEFAULT_PROMPT_TEMPLATE } from '@/shared/prompt-defaults';
  import { PRESETS, configFromPreset, presetById } from '@/shared/presets';
  import { ensureHostPermission, hasHostPermission } from '@/shared/permissions';
  import { parseSelectorList, toMatchPattern, type SiteRule } from '@/shared/site-rules';
  import { estimateCostUsd, type UsageByMonth, type UsageEntry } from '@/background/usage';
  import type { ImportResult } from '@/shared/messages';

  // 옵션 페이지는 키 값을 받아 서비스 워커에 넘기기만 하고, 저장된 값은 끝 4자리만 본다(설계서 §7.1).

  let settings = $state<Settings | null>(null);
  let editingId = $state<string>('');
  let keyStatus = $state<KeyStatus>({ count: 0, last4: [] });
  let keyInput = $state('');
  let models = $state<string[]>([]);
  let modelsLoading = $state(false);
  let modelsError = $state('');
  let testing = $state(false);
  let testResult = $state<ProviderTestResult | null>(null);
  let savedNote = $state('');
  let permission = $state<{ pattern: string | null; granted: boolean } | null>(null);
  let addPresetId = $state('openai');
  let newRule = $state<{ match: string; mode: SiteRule['mode']; include: string; exclude: string }>({ match: '', mode: 'always', include: '', exclude: '' });
  let ruleNote = $state('');
  let usage = $state<{ usage: UsageByMonth; month: string } | null>(null);
  let includeKeys = $state(false);
  let importResult = $state<ImportResult | null>(null);
  let importError = $state('');
  let fileInput: HTMLInputElement | undefined = $state();
  let cacheInfo = $state<{ persistent: { count: number; bytes: number; maxBytes: number }; session: { count: number; bytes: number } } | null>(null);

  const provider = $derived(settings?.providers.find((p) => p.id === editingId) ?? null);
  const preset = $derived(provider?.presetId ? presetById(provider.presetId) : undefined);
  const keyOptional = $derived(preset?.keyOptional ?? false);
  const canUse = $derived(keyStatus.count > 0 || keyOptional);

  onMount(async () => {
    settings = await send({ type: 'settings.get' });
    editingId = settings.activeProviderId;
    await loadProviderState();
    await refreshCache();
    await refreshUsage();
  });

  async function refreshUsage() {
    usage = await send({ type: 'usage.get' });
  }

  async function clearUsage() {
    await send({ type: 'usage.clear' });
    await refreshUsage();
    flashSaved('사용량 기록을 지웠습니다.');
  }

  type UsageRow = { providerId: string; model: string; e: UsageEntry; cost: number | null };
  const usageRows = $derived.by((): UsageRow[] => {
    if (!usage || !settings) return [];
    const month = usage.usage[usage.month] ?? {};
    const rows: UsageRow[] = [];
    for (const [providerId, models] of Object.entries(month)) {
      for (const [model, e] of Object.entries(models)) rows.push({ providerId, model, e, cost: estimateCostUsd(model, e) });
    }
    return rows.sort((a, b) => (b.cost ?? 0) - (a.cost ?? 0));
  });
  const usageTotal = $derived(usageRows.reduce((s, r) => s + (r.cost ?? 0), 0));
  function providerName(id: string): string {
    return settings?.providers.find((p) => p.id === id)?.name ?? id;
  }
  function fmtTokens(n: number): string {
    return n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(n);
  }

  async function exportSettings() {
    const bundle = await send({ type: 'settings.export', includeKeys });
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `llm-translate-settings-${bundle.exportedAt.slice(0, 10)}${includeKeys ? '-with-keys' : ''}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    flashSaved(includeKeys ? '키를 포함해 내보냈습니다. 파일을 안전한 곳에 두세요.' : '설정을 내보냈습니다(키 제외).');
  }

  async function importSettings(ev: Event) {
    const file = (ev.target as HTMLInputElement).files?.[0];
    if (!file) return;
    importError = '';
    importResult = null;
    try {
      const payload = JSON.parse(await file.text());
      importResult = await send({ type: 'settings.import', payload });
      settings = await send({ type: 'settings.get' });
      editingId = settings.activeProviderId;
      await loadProviderState();
      flashSaved('설정을 가져왔습니다.');
    } catch (e) {
      importError = e instanceof Error ? e.message : String(e);
    } finally {
      if (fileInput) fileInput.value = '';
    }
  }

  /** 가져온 설정에 들어 있던 주소·사이트의 접근 권한을 한 번에 요청한다(사용자 클릭 안). */
  async function grantImported() {
    if (!importResult) return;
    try {
      const granted = await browser.permissions.request({ origins: importResult.needPermissions });
      if (granted) {
        importResult = { ...importResult, needPermissions: [] };
        await send({ type: 'siteRules.sync' });
        await loadProviderState();
        flashSaved('접근 권한을 받았습니다.');
      }
    } catch (e) {
      importError = e instanceof Error ? e.message : String(e);
    }
  }

  async function loadProviderState() {
    if (!provider) return;
    keyStatus = await send({ type: 'secrets.status', providerId: provider.id });
    models = [];
    modelsError = '';
    testResult = null;
    keyInput = '';
    permission = provider.baseUrl ? await hasHostPermission(provider.baseUrl) : null;
  }

  async function selectProvider(id: string) {
    editingId = id;
    await loadProviderState();
  }

  async function saveSettings() {
    if (!settings) return;
    await send({ type: 'settings.set', settings: $state.snapshot(settings) });
    flashSaved('설정을 저장했습니다.');
  }

  async function setActive(id: string) {
    if (!settings) return;
    settings.activeProviderId = id;
    await saveSettings();
  }

  async function addProvider() {
    if (!settings) return;
    const p = presetById(addPresetId);
    if (!p) return;
    const cfg = configFromPreset(p, settings.providers.map((x) => x.id));
    settings.providers.push(cfg);
    await saveSettings();
    await selectProvider(cfg.id);
  }

  async function removeProvider() {
    if (!settings || !provider || settings.providers.length <= 1) return;
    const id = provider.id;
    settings.providers = settings.providers.filter((p) => p.id !== id);
    if (settings.activeProviderId === id) settings.activeProviderId = settings.providers[0]!.id;
    await send({ type: 'secrets.setKeys', providerId: id, apiKeys: [] });
    await saveSettings();
    await selectProvider(settings.activeProviderId);
  }

  /** 주소를 저장하면서 그 도메인의 호스트 권한을 요청한다. 사용자 클릭 안에서 불러야 권한 창이 뜬다. */
  async function saveBaseUrl() {
    if (!provider) return;
    await saveSettings();
    if (provider.baseUrl?.trim()) {
      permission = await ensureHostPermission(provider.baseUrl);
      if (!permission.granted) flashSaved(permission.pattern ? '주소는 저장했지만 접근 권한을 받지 못했습니다. 권한 없이는 호출이 실패합니다.' : '주소 형식이 올바르지 않습니다. http(s)://호스트/경로 형식으로 입력하세요.');
    } else {
      permission = null;
    }
  }

  async function saveKeys() {
    if (!provider) return;
    const keys = parseKeyInput(keyInput);
    if (keys.length === 0) return;
    keyStatus = await send({ type: 'secrets.setKeys', providerId: provider.id, apiKeys: keys });
    keyInput = '';
    testResult = null;
    flashSaved(`API 키 ${keyStatus.count}개를 저장했습니다.`);
  }

  async function clearKeys() {
    if (!provider) return;
    keyStatus = await send({ type: 'secrets.setKeys', providerId: provider.id, apiKeys: [] });
    models = [];
    flashSaved('API 키를 삭제했습니다.');
  }

  async function loadModels() {
    if (!provider) return;
    modelsLoading = true;
    modelsError = '';
    await saveSettings();
    try {
      const res = await send({ type: 'provider.listModels', providerId: provider.id });
      models = res.models;
      if (models.length > 0 && provider.model && !models.includes(provider.model)) models = [provider.model, ...models];
      if (models.length === 0) modelsError = '제공자가 모델 목록을 돌려주지 않았습니다. 모델명을 직접 입력하세요.';
    } catch (e) {
      modelsError = e instanceof Error ? e.message : String(e);
    } finally {
      modelsLoading = false;
    }
  }

  async function test() {
    if (!provider || !settings) return;
    testing = true;
    testResult = null;
    await send({ type: 'settings.set', settings: $state.snapshot(settings) });
    try {
      testResult = await send({ type: 'provider.test', providerId: provider.id });
    } catch (e) {
      testResult = { ok: false, model: provider.model, message: e instanceof Error ? e.message : String(e), latencyMs: 0 };
    } finally {
      testing = false;
    }
  }

  function resetPrompt() {
    if (!settings) return;
    settings.promptTemplate = DEFAULT_PROMPT_TEMPLATE;
    saveSettings();
  }

  async function refreshCache() {
    cacheInfo = await send({ type: 'cache.stats' });
  }

  async function clearCache() {
    await send({ type: 'cache.clear' });
    await refreshCache();
    flashSaved('번역 캐시를 비웠습니다.');
  }

  /** 규칙을 저장하고, 'always' 규칙이면 그 패턴의 호스트 권한을 요청한 뒤 자동 주입 스크립트를 다시 등록한다. */
  async function addRule() {
    if (!settings) return;
    const match = newRule.match.trim();
    if (!match) return;
    const rule: SiteRule = { match, mode: newRule.mode };
    const inc = parseSelectorList(newRule.include);
    const exc = parseSelectorList(newRule.exclude);
    if (inc.length) rule.include = inc;
    if (exc.length) rule.exclude = exc;
    settings.siteRules = [...settings.siteRules.filter((r) => r.match !== match), rule];
    await saveSettings();
    newRule = { match: '', mode: 'always', include: '', exclude: '' };
    await afterRuleChange(rule);
  }

  async function removeRule(match: string) {
    if (!settings) return;
    settings.siteRules = settings.siteRules.filter((r) => r.match !== match);
    await saveSettings();
    await send({ type: 'siteRules.sync' });
  }

  async function afterRuleChange(rule: SiteRule) {
    ruleNote = '';
    if (rule.mode === 'always') {
      const mp = toMatchPattern(rule.match);
      if (!mp) {
        ruleNote = `「${rule.match}」은 자동 주입 패턴으로 쓸 수 없습니다. https://호스트/* 형식으로 적으세요.`;
      } else {
        let granted = false;
        try {
          granted = (await browser.permissions.contains({ origins: [mp] })) || (await browser.permissions.request({ origins: [mp] }));
        } catch {
          granted = false;
        }
        if (!granted) ruleNote = `${mp} 접근 권한을 받지 못해 자동 번역이 동작하지 않습니다. 규칙을 다시 추가해 권한을 허용하세요.`;
      }
    }
    const res = await send({ type: 'siteRules.sync' });
    if (!ruleNote) flashSaved(`사이트 규칙을 저장했습니다. 자동 번역 등록 ${res.registered.length}건.`);
  }

  function mb(bytes: number): string {
    return (bytes / 1024 / 1024).toFixed(1);
  }

  function flashSaved(text: string) {
    savedNote = text;
    setTimeout(() => (savedNote = ''), 3500);
  }

  function label(p: ProviderConfig): string {
    return p.model ? `${p.name} · ${p.model}` : p.name;
  }
</script>

<main>
  <h1>LLM Translate 설정</h1>
  <p class="hint">API 키는 이 브라우저의 확장 저장소에만 보관되며 다른 기기로 동기화되지 않습니다.</p>

  {#if settings && provider}
    <section>
      <h2>제공자</h2>
      <div class="field">
        <ul class="providers">
          {#each settings.providers as p (p.id)}
            <li class:selected={p.id === editingId}>
              <label class="radio">
                <input type="radio" name="active" value={p.id} checked={settings.activeProviderId === p.id} onchange={() => setActive(p.id)} />
                <span>번역에 사용</span>
              </label>
              <button class="name" onclick={() => selectProvider(p.id)}>{label(p)}</button>
            </li>
          {/each}
        </ul>
        <div class="row">
          <select bind:value={addPresetId} aria-label="추가할 제공자">
            {#each PRESETS as p (p.id)}
              <option value={p.id}>{p.name}</option>
            {/each}
          </select>
          <button onclick={addProvider}>제공자 추가</button>
        </div>
      </div>
    </section>

    <section>
      <h2>편집: {provider.name}</h2>
      {#if preset}<p class="hint">{preset.hint}</p>{/if}

      <div class="field">
        <label for="pname">이름</label>
        <input id="pname" type="text" bind:value={provider.name} onblur={saveSettings} />
      </div>

      <div class="field">
        <label for="baseurl">base URL {provider.kind === 'anthropic' ? '(선택, 프록시용)' : ''}</label>
        <div class="row">
          <input id="baseurl" type="text" bind:value={provider.baseUrl} placeholder={provider.kind === 'anthropic' ? 'https://api.anthropic.com' : 'https://…/v1'} />
          <button onclick={saveBaseUrl}>주소 저장·권한 요청</button>
        </div>
        {#if permission?.pattern}
          <p class="hint" class:warn={!permission.granted}>
            {permission.granted ? `접근 권한 있음: ${permission.pattern}` : `접근 권한 없음: ${permission.pattern} — 「주소 저장·권한 요청」을 눌러 허용하세요.`}
          </p>
        {:else}
          <p class="hint">확장은 여기 적힌 도메인에만 요청합니다. 새 주소를 저장하면 그 도메인의 접근 권한을 묻습니다.</p>
        {/if}
      </div>

      <div class="field">
        <label for="apikey">API 키 {keyOptional ? '(선택)' : ''}</label>
        <div class="row">
          <input id="apikey" type="password" bind:value={keyInput} placeholder={keyStatus.count > 0 ? '새 키를 입력하면 기존 키를 교체합니다' : keyOptional ? '로컬 런타임은 비워 둡니다' : 'sk-…'} autocomplete="off" />
          <button onclick={saveKeys} disabled={keyInput.trim().length === 0}>키 저장</button>
          {#if keyStatus.count > 0}
            <button onclick={clearKeys}>삭제</button>
          {/if}
        </div>
        <p class="hint">
          {#if keyStatus.count > 0}
            저장된 키 {keyStatus.count}개 (끝자리 {keyStatus.last4.map((s) => `…${s}`).join(', ')}).
          {:else}
            저장된 키가 없습니다.
          {/if}
          키 여러 개를 쉼표로 구분해 넣으면 요청마다 번갈아 사용합니다.
        </p>
      </div>

      <div class="field">
        <label for="model">모델</label>
        <div class="row">
          {#if models.length > 0}
            <select id="model" bind:value={provider.model} onchange={saveSettings}>
              {#each models as m (m)}
                <option value={m}>{m}</option>
              {/each}
            </select>
          {:else}
            <input id="model" type="text" bind:value={provider.model} onblur={saveSettings} placeholder="모델명" />
          {/if}
          <button onclick={loadModels} disabled={modelsLoading || !canUse}>
            {modelsLoading ? '불러오는 중…' : '모델 목록 불러오기'}
          </button>
        </div>
        {#if modelsError}
          <p class="hint warn">{modelsError}</p>
        {:else if provider.kind === 'anthropic'}
          <p class="hint">기본값 claude-opus-5-5. 비용을 낮추려면 claude-sonnet-5-5 또는 claude-haiku-5-5.</p>
        {/if}
      </div>

      <div class="field">
        <label for="pconc">동시 요청 수(이 제공자)</label>
        <input
          id="pconc"
          type="number"
          min="1"
          max="10"
          value={provider.concurrency ?? ''}
          placeholder={`기본 ${provider.presetId ? (presetById(provider.presetId)?.concurrency ?? settings.concurrency) : settings.concurrency}`}
          onchange={(e) => {
            const v = Number((e.currentTarget as HTMLInputElement).value);
            provider!.concurrency = v > 0 ? v : undefined;
            void saveSettings();
          }}
        />
        <p class="hint">비우면 기본값을 씁니다. 로컬 브리지는 6, 로컬 모델은 1, 그 밖에는 「성능」의 동시 요청 수입니다.</p>
      </div>

      {#if provider.kind === 'openai-compatible'}
        <div class="field">
          <label for="jsonmode">JSON 응답 강제 방식</label>
          <select id="jsonmode" bind:value={provider.jsonMode} onchange={saveSettings}>
            <option value="json_schema">json_schema (가장 안전)</option>
            <option value="json_object">json_object</option>
            <option value="none">없음 (프롬프트로만 요청)</option>
          </select>
          <p class="hint">제공자가 지원하지 않는 방식이면 400 오류를 보고 자동으로 한 단계 낮춰 다시 보냅니다.</p>
        </div>
      {/if}

      <div class="field">
        <div class="row">
          <button class="primary" onclick={test} disabled={testing || !canUse}>
            {testing ? '테스트 중…' : '연결 테스트'}
          </button>
          {#if settings.providers.length > 1}
            <button class="danger" onclick={removeProvider}>이 제공자 삭제</button>
          {/if}
        </div>
        <p class="hint">"Hello, world."를 한국어로 번역해 키·모델·네트워크를 한 번에 확인합니다.</p>
        {#if testResult}
          <div class="result" class:ok={testResult.ok} class:error={!testResult.ok}>
            {#if testResult.ok}
              성공 · {testResult.model} · {testResult.latencyMs} ms<br />
              응답: {testResult.message}
            {:else}
              실패 · {testResult.message}
            {/if}
          </div>
        {/if}
      </div>
    </section>

    <section>
      <h2>번역</h2>
      <div class="field">
        <label for="target">대상 언어</label>
        <select id="target" bind:value={settings.targetLang} onchange={saveSettings}>
          <option value="ko">한국어</option>
          <option value="en">English</option>
          <option value="ja">日本語</option>
          <option value="zh">中文</option>
        </select>
      </div>
      <div class="field">
        <label for="mode">기본 표시 모드</label>
        <select id="mode" bind:value={settings.displayMode} onchange={saveSettings}>
          <option value="bilingual">원문·번역 병기</option>
          <option value="translation-only">번역문만</option>
        </select>
      </div>
      <div class="field">
        <label><input type="checkbox" bind:checked={settings.sendPageTitle} onchange={saveSettings} /> 페이지 제목을 문맥으로 함께 보냅니다</label>
        <p class="hint">끄면 제공자에 보내는 정보가 번역 대상 문단 텍스트뿐이 됩니다.</p>
      </div>
    </section>

    <section>
      <h2>사이트 규칙</h2>
      <p class="hint">자주 가는 사이트는 열자마자 번역하고(항상), 은행·사내 시스템은 번역에서 뺍니다(안 함). 포함·제외 선택자로 번역 범위를 좁힐 수 있습니다.</p>
      {#if settings.siteRules.length > 0}
        <table class="rules">
          <thead><tr><th>URL 패턴</th><th>모드</th><th>포함</th><th>제외</th><th></th></tr></thead>
          <tbody>
            {#each settings.siteRules as r (r.match)}
              <tr>
                <td><code>{r.match}</code></td>
                <td>{r.mode === 'always' ? '항상 번역' : r.mode === 'never' ? '번역 안 함' : '물어보기'}</td>
                <td>{r.include?.join(', ') ?? ''}</td>
                <td>{r.exclude?.join(', ') ?? ''}</td>
                <td><button onclick={() => removeRule(r.match)}>삭제</button></td>
              </tr>
            {/each}
          </tbody>
        </table>
      {/if}
      <div class="row">
        <div class="field">
          <label for="rule-match">URL 패턴</label>
          <input id="rule-match" type="text" bind:value={newRule.match} placeholder="https://news.ycombinator.com/*" />
        </div>
        <div class="field">
          <label for="rule-mode">모드</label>
          <select id="rule-mode" bind:value={newRule.mode}>
            <option value="always">항상 번역</option>
            <option value="never">번역 안 함</option>
            <option value="ask">물어보기(기본)</option>
          </select>
        </div>
      </div>
      <div class="row">
        <div class="field">
          <label for="rule-include">포함 선택자(선택)</label>
          <input id="rule-include" type="text" bind:value={newRule.include} placeholder=".comment, .titleline" />
        </div>
        <div class="field">
          <label for="rule-exclude">제외 선택자(선택)</label>
          <input id="rule-exclude" type="text" bind:value={newRule.exclude} placeholder=".reply, code" />
        </div>
      </div>
      <button class="primary" onclick={addRule} disabled={newRule.match.trim().length === 0}>규칙 추가·권한 요청</button>
      {#if ruleNote}<p class="hint warn">{ruleNote}</p>{/if}
      <p class="hint">「항상 번역」 규칙은 그 사이트의 접근 권한을 추가로 묻습니다. 허용해야 페이지를 열 때 자동으로 번역됩니다.</p>
    </section>

    <section>
      <h2>호버·선택 번역</h2>
      <div class="field">
        <label><input type="checkbox" bind:checked={settings.hoverEnabled} onchange={saveSettings} /> 보조키를 누른 채 문단에 마우스를 올리면 그 문단만 번역</label>
      </div>
      <div class="field">
        <label for="hoverkey">호버 보조키</label>
        <select id="hoverkey" bind:value={settings.hoverKey} onchange={saveSettings}>
          <option value="Shift">Shift</option>
          <option value="Alt">Alt (Option)</option>
          <option value="Control">Control</option>
          <option value="Meta">Command (⌘) / Win</option>
        </select>
      </div>
      <div class="field">
        <label><input type="checkbox" bind:checked={settings.selectionEnabled} onchange={saveSettings} /> 텍스트를 드래그하면 「번역」 버튼을 띄움</label>
        <p class="hint">버튼을 누르면 선택한 문장의 번역이 떠 있는 카드에 나옵니다. 페이지는 바뀌지 않습니다.</p>
      </div>
      <p class="hint">단축키: Alt+A 본문 번역/원문 보기, Alt+W 전체 페이지. 변경은 chrome://extensions/shortcuts 에서 합니다. 우클릭 메뉴에서도 번역할 수 있습니다.</p>
    </section>

    <section>
      <h2>표시 스타일</h2>
      <div class="field">
        <label for="style">번역문 스타일</label>
        <select id="style" bind:value={settings.stylePreset} onchange={saveSettings}>
          <option value="default">기본 (원문과 같은 글꼴)</option>
          <option value="underline">밑줄</option>
          <option value="background">옅은 배경</option>
          <option value="dim-original">원문 흐리게</option>
          <option value="custom">사용자 CSS</option>
        </select>
        <p class="hint">바꾼 스타일은 다음 번역부터 적용됩니다. 번역 중인 페이지는 「원문 보기」 뒤 다시 번역하세요.</p>
      </div>
      {#if settings.stylePreset === 'custom'}
        <div class="field">
          <label for="css">사용자 CSS</label>
          <textarea id="css" rows="6" bind:value={settings.customCss} onblur={saveSettings} placeholder={'[data-llmt-role="translation"] { color: #555; font-size: 0.95em; }'}></textarea>
          <p class="hint">번역문 선택자는 <code>[data-llmt-role="translation"]</code>, 원문 블록은 <code>[data-llmt-id]</code> 입니다.</p>
        </div>
      {/if}
    </section>

    <section>
      <h2>번역 캐시</h2>
      <div class="field">
        <label for="cache">캐시 모드</label>
        <select id="cache" bind:value={settings.cacheMode} onchange={saveSettings}>
          <option value="persistent">영구 (최대 50 MB, 오래된 것부터 삭제)</option>
          <option value="session">브라우저를 닫을 때까지</option>
          <option value="off">사용 안 함</option>
        </select>
        <p class="hint">같은 문단을 같은 모델·언어·프롬프트로 다시 만나면 API 를 부르지 않습니다. 프롬프트나 용어집을 바꾸면 이전 캐시는 쓰지 않습니다.</p>
      </div>
      {#if cacheInfo}
        <p class="hint">
          영구 캐시 {cacheInfo.persistent.count.toLocaleString()}개 · {mb(cacheInfo.persistent.bytes)} / {mb(cacheInfo.persistent.maxBytes)} MB ·
          세션 캐시 {cacheInfo.session.count.toLocaleString()}개
        </p>
      {/if}
      <button onclick={clearCache}>캐시 비우기</button>
    </section>

    <section>
      <h2>프롬프트</h2>
      <div class="field">
        <label for="prompt">시스템 프롬프트</label>
        <textarea id="prompt" rows="12" bind:value={settings.promptTemplate} onblur={saveSettings}></textarea>
        <p class="hint">
          플레이스홀더: <code>{'{{from}}'}</code> 원문 언어 · <code>{'{{to}}'}</code> 대상 언어 · <code>{'{{title}}'}</code> 페이지 제목 · <code>{'{{glossary}}'}</code> 용어집.
          번호 태그(&lt;1&gt;…&lt;/1&gt;)를 보존하라는 규칙은 지우지 마세요. 지우면 링크·강조가 사라집니다.
        </p>
        <button onclick={resetPrompt}>기본값으로 되돌리기</button>
      </div>
      <div class="field">
        <label for="glossary">용어집</label>
        <textarea id="glossary" rows="4" bind:value={settings.glossary} onblur={saveSettings} placeholder="한 줄에 하나, 예: transformer = 트랜스포머"></textarea>
        <p class="hint">「원어 = 역어」 형식. 비워 두면 프롬프트에 들어가지 않습니다.</p>
      </div>
    </section>

    <section>
      <h2>성능</h2>
      <div class="row">
        <div class="field">
          <label for="chars">배치 최대 글자 수</label>
          <input id="chars" type="number" min="200" max="6000" step="100" bind:value={settings.batchMaxChars} onblur={saveSettings} />
        </div>
        <div class="field">
          <label for="items">배치 최대 문단 수</label>
          <input id="items" type="number" min="1" max="50" bind:value={settings.batchMaxItems} onblur={saveSettings} />
        </div>
      </div>
      <div class="row">
        <div class="field">
          <label for="conc">동시 요청 수</label>
          <input id="conc" type="number" min="1" max="10" bind:value={settings.concurrency} onblur={saveSettings} />
        </div>
        <div class="field">
          <label for="rps">초당 요청 상한</label>
          <input id="rps" type="number" min="1" max="20" bind:value={settings.requestsPerSecond} onblur={saveSettings} />
        </div>
      </div>
      <p class="hint">기본값(1,500자·20문단·동시 4·초당 5)은 개인 API 키의 분당 한도를 넘기지 않는 선입니다. 429 오류가 잦으면 동시 요청 수를 줄이세요. 로컬 브리지(동시 6)와 로컬 모델(동시 1)은 제공자 편집의 값을 따릅니다.</p>
      <div class="field">
        <label><input type="checkbox" bind:checked={settings.eagerTranslate} onchange={saveSettings} /> 페이지 전체를 바로 번역</label>
        <p class="hint">기본으로 켜져 있습니다. 번역을 시작하는 순간 페이지 전체(PDF 는 모든 쪽)를 위에서부터 동시에 보내 긴 문서가 빨리 끝나지만, 읽지 않을 부분까지 번역해 API 비용이나 구독 사용량이 늘어납니다. 끄면 화면 근처 문단부터 번역하고 스크롤에 맞춰 이어 갑니다.</p>
      </div>
    </section>

    <section>
      <h2>이번 달 사용량 ({usage?.month ?? ''})</h2>
      {#if usageRows.length === 0}
        <p class="hint">아직 기록이 없습니다. 번역할 때 제공자가 돌려준 토큰 수를 더해 둡니다.</p>
      {:else}
        <table class="rules">
          <thead><tr><th>제공자</th><th>모델</th><th>요청</th><th>입력 토큰</th><th>출력 토큰</th><th>추정 비용</th></tr></thead>
          <tbody>
            {#each usageRows as r (r.providerId + r.model)}
              <tr>
                <td>{providerName(r.providerId)}</td>
                <td><code>{r.model}</code></td>
                <td>{r.e.requests.toLocaleString()}</td>
                <td>{fmtTokens(r.e.inputTokens)}</td>
                <td>{fmtTokens(r.e.outputTokens)}</td>
                <td>{r.cost === null ? '단가 미등록' : `$${r.cost.toFixed(3)}`}</td>
              </tr>
            {/each}
          </tbody>
        </table>
        <p class="hint">추정 합계 ${usageTotal.toFixed(2)} (단가가 등록된 Anthropic 모델만 합산). 캐시 적중분은 요청하지 않으므로 포함되지 않습니다. 실제 청구액은 제공자 콘솔에서 확인하세요.</p>
      {/if}
      <button onclick={clearUsage}>사용량 기록 지우기</button>
    </section>

    <section>
      <h2>백업</h2>
      <div class="field">
        <label><input type="checkbox" bind:checked={includeKeys} /> API 키도 함께 내보내기</label>
        <p class="hint">기본은 키를 뺍니다. 키를 포함한 파일은 그 자체로 결제 권한이 있으니 공유하지 마세요.</p>
        <button onclick={exportSettings}>설정 내보내기(JSON)</button>
      </div>
      <div class="field">
        <label for="import">설정 가져오기</label>
        <input id="import" type="file" accept="application/json,.json" bind:this={fileInput} onchange={importSettings} />
        <p class="hint">가져오면 현재 설정을 파일 내용으로 바꿉니다. 파일에 키가 있으면 키도 저장됩니다.</p>
        {#if importError}<p class="hint warn">{importError}</p>{/if}
        {#if importResult}
          <p class="hint">제공자 {importResult.providers}개, 사이트 규칙 {importResult.siteRules}개, 키 {importResult.keysImported}개 제공자분을 가져왔습니다.</p>
          {#if importResult.needPermissions.length > 0}
            <p class="hint warn">접근 권한이 아직 없는 주소·사이트: {importResult.needPermissions.join(', ')}</p>
            <button class="primary" onclick={grantImported}>접근 권한 한 번에 요청</button>
          {/if}
        {/if}
      </div>
    </section>

    {#if savedNote}
      <p class="saved">{savedNote}</p>
    {/if}
  {:else}
    <p>설정을 불러오는 중…</p>
  {/if}
</main>
