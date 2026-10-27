// 설정 가져오기/내보내기(설계서 §5.9 ⑥). 내보내기는 기본적으로 키를 뺀다.
import type { ExportBundle, ImportResult } from '@/shared/messages';
import { DEFAULT_SETTINGS, loadSecrets, loadSettings, saveSecrets, saveSettings, type Settings } from '@/shared/settings';
import { originPattern } from '@/shared/presets';
import { toMatchPattern } from '@/shared/site-rules';

export async function exportBundle(includeKeys: boolean): Promise<ExportBundle> {
  const settings = await loadSettings();
  const bundle: ExportBundle = {
    app: 'llm-translate-extension',
    version: 1,
    exportedAt: new Date().toISOString(),
    settings,
  };
  if (includeKeys) bundle.secrets = await loadSecrets();
  return bundle;
}

export async function importBundle(payload: unknown): Promise<ImportResult> {
  const b = payload as Partial<ExportBundle> | null;
  if (!b || typeof b !== 'object' || b.app !== 'llm-translate-extension' || !b.settings || typeof b.settings !== 'object') {
    throw new Error('이 확장이 내보낸 설정 파일이 아닙니다.');
  }
  const incoming = b.settings as Partial<Settings>;
  const merged: Settings = { ...structuredClone(DEFAULT_SETTINGS), ...incoming, version: 1 };
  if (!Array.isArray(merged.providers) || merged.providers.length === 0) {
    throw new Error('설정 파일에 제공자가 없습니다.');
  }
  if (!merged.providers.some((p) => p.id === merged.activeProviderId)) merged.activeProviderId = merged.providers[0]!.id;
  if (!Array.isArray(merged.siteRules)) merged.siteRules = [];
  await saveSettings(merged);

  let keysImported = 0;
  if (b.secrets && typeof b.secrets === 'object') {
    const current = await loadSecrets();
    for (const [id, v] of Object.entries(b.secrets)) {
      if (Array.isArray(v?.apiKeys) && v.apiKeys.length > 0 && merged.providers.some((p) => p.id === id)) {
        current[id] = { apiKeys: v.apiKeys.filter((k): k is string => typeof k === 'string') };
        keysImported += 1;
      }
    }
    await saveSecrets(current);
  }

  const needPermissions = new Set<string>();
  for (const p of merged.providers) {
    const pat = p.baseUrl ? originPattern(p.baseUrl) : null;
    if (pat && !(await browser.permissions.contains({ origins: [pat] }).catch(() => false))) needPermissions.add(pat);
  }
  for (const r of merged.siteRules.filter((r) => r.mode === 'always')) {
    const pat = toMatchPattern(r.match);
    if (pat && !(await browser.permissions.contains({ origins: [pat] }).catch(() => false))) needPermissions.add(pat);
  }
  return { ok: true, providers: merged.providers.length, siteRules: merged.siteRules.length, keysImported, needPermissions: [...needPermissions] };
}
