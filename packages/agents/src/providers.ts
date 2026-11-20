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
export async function fetchProviders(): Promise<Provider[]> {
  const providers = await api<Provider[]>('/providers');
  try {localStorage.setItem(key, JSON.stringify(providers));} catch {}
  return providers;
}
export async function fetchAgentModelPreference(): Promise<AgentModelPreference> {
  // Conversation pages cannot reach /model-settings (packages/browser/overlay/.../hydra/agent_page.cc).
  return api<AgentModelPreference>('/providers/preference');
}
