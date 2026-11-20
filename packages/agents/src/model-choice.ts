// Pure model-selection helpers shared by the agent composers and Settings.
export type Effort = {id: string; description?: string};
export type ProviderModel = {id: string; name: string; default?: boolean; efforts?: Effort[]; defaultEffort?: string};
export type Provider = {id: string; name: string; models: ProviderModel[]};
export type AgentModel = {provider: string; model: string};
// A pinned default may also pin an effort; without one the model's own default applies.
export type AgentDefault = AgentModel & {effort?: string};
// `default` null means "Last used": the model of the most recently started agent.
// `effort` is the last reasoning effort picked in any composer (only /providers/preference includes it).
export type AgentModelPreference = {default: AgentDefault | null; last: AgentModel | null; effort?: string};
export const modelKey = (provider: string, model: string) => JSON.stringify([provider, model]);
export function defaultModel(providers: Provider[]): string {
  const models = providers.flatMap(provider => provider.models.map(model => ({...model, key: modelKey(provider.id, model.id)})));
  return (models.find(model => model.default) || models[0])?.key || '';
}
// A manually chosen model wins, then the last started agent's model, then the provider default.
// Saved models that are no longer connected are skipped.
export function preferredModel(providers: Provider[], preference?: AgentModelPreference | null): string {
  const available = (choice?: AgentModel | null) => choice && providers.some(p => p.id === choice.provider && p.models.some(m => m.id === choice.model)) ? modelKey(choice.provider, choice.model) : '';
  return available(preference?.default) || available(preference?.last) || defaultModel(providers);
}
// The effort new agents start with: the pinned default's when that model is in use,
// otherwise the last effort picked. Composers narrow it to what the model supports.
export function preferredEffort(providers: Provider[], preference?: AgentModelPreference | null): string {
  const pinned = preference?.default;
  if (pinned && providers.some(p => p.id === pinned.provider && p.models.some(m => m.id === pinned.model))) return pinned.effort || '';
  return preference?.effort || '';
}
