// Pure model-selection helpers shared by the agent composers and Settings.
export type Provider = {id: string; name: string; models: {id: string; name: string; default?: boolean}[]};
export type AgentModel = {provider: string; model: string};
// `default` null means "Last used": the model of the most recently started agent.
export type AgentModelPreference = {default: AgentModel | null; last: AgentModel | null};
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
