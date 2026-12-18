import { PROVIDERS, type ProviderKind } from '@droidex/protocol';

/**
 * Whether voice mode can run on a chat or on a draft that has not started yet.
 *
 * The provider registry names the harnesses with a realtime voice thread
 * (`ProviderVoice` in the sidecar). A harness with no voice hides the control
 * instead of showing one that cannot connect.
 */
export function canUseVoice(provider: ProviderKind | null | undefined): boolean {
  return provider != null && PROVIDERS[provider].capabilities.voice;
}
