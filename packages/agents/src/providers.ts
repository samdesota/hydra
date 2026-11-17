import {api} from './client';

export type Provider = {id: string; name: string; models: {id: string; name: string; default?: boolean}[]};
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
export const modelKey = (provider: string, model: string) => JSON.stringify([provider, model]);
export function defaultModel(providers: Provider[]): string {
  const models = providers.flatMap(provider => provider.models.map(model => ({...model, key: modelKey(provider.id, model.id)})));
  return (models.find(model => model.default) || models[0])?.key || '';
}
