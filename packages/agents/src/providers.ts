import {api} from './client';
import type {AgentModelPreference, Provider} from './model-choice';
export {defaultModel, modelKey, preferredEffort, preferredModel, type AgentDefault, type AgentModel, type AgentModelPreference, type Provider} from './model-choice';
const key = 'hydra.agents.providers';

// Discovering providers can take seconds, so composers show the last known
// list immediately and replace it when a fresh one arrives.
export function readCachedProviders(): Provider[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(value) && value.every(item => item && typeof item.id === 'string' && Array.isArray(item.models)) ? value as Provider[] : [];
  } catch {return [];}
}
// The worker answers at once and discovers in the background (server/providers.mjs),
// so ask again until it is done. `refresh` checks again even if the list is recent.
const POLL_MS = 250;
export async function fetchProviders({refresh = false} = {}): Promise<Provider[]> {
  type Discovery = {providers: Provider[]; checking: boolean};
  let result = await api<Discovery>('/providers', refresh ? {refresh: true} : undefined);
  while (result.checking) {
    await new Promise(resolve => setTimeout(resolve, POLL_MS));
    result = await api<Discovery>('/providers');
  }
  const {providers} = result;
  try {localStorage.setItem(key, JSON.stringify(providers));} catch {}
  return providers;
}
export async function fetchAgentModelPreference(): Promise<AgentModelPreference> {
  // Conversation pages cannot reach /model-settings (packages/browser/overlay/.../hydra/agent_page.cc).
  return api<AgentModelPreference>('/providers/preference');
}
