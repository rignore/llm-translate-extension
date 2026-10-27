import { loadSecrets, loadSettings, type ProviderConfig } from '@/shared/settings';
import { AnthropicProvider } from './anthropic';
import { OpenAICompatibleProvider } from './openai-compatible';
import { ProviderError, type Provider } from './types';

export async function getProvider(providerId: string): Promise<Provider> {
  const settings = await loadSettings();
  const config = settings.providers.find((p) => p.id === providerId);
  if (!config) throw new ProviderError(`제공자 설정을 찾을 수 없습니다: ${providerId}`, 'not-found');
  const secrets = await loadSecrets();
  const apiKeys = secrets[providerId]?.apiKeys ?? [];
  return createProvider(config, apiKeys);
}

export function createProvider(config: ProviderConfig, apiKeys: string[]): Provider {
  switch (config.kind) {
    case 'anthropic':
      return new AnthropicProvider(config, apiKeys);
    case 'openai-compatible':
      return new OpenAICompatibleProvider(config, apiKeys);
  }
}
