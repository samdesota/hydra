import {For, Match, Show, Switch, createResource} from 'solid-js';
import {api} from './client';

type ProviderStatus = {id: string; name: string; state: 'connected' | 'signed-out' | 'unavailable'; signIn?: string};
/** How to connect each provider that is not connected. Changing `revision` asks again. */
export function ProviderHelp(props: {revision: unknown}) {
  const [status] = createResource(() => ({revision: props.revision}), () => api<ProviderStatus[]>('/providers/status').catch(() => []));
  const missing = () => (status.latest || []).filter(item => item.state !== 'connected');
  return <Show when={missing().length}><dl class="provider-help"><For each={missing()}>{item => <>
    <dt>{item.name}</dt>
    <dd><Switch>
      <Match when={item.id === 'open'}>{item.state === 'signed-out' ? 'Running without models. Download one in Ollama.' : 'Not running. Install Ollama from ollama.com, download a model and start it.'}</Match>
      <Match when={item.signIn}>{item.state === 'signed-out' ? 'Not signed in.' : 'Did not respond.'} To sign in, run this in Terminal: <code>{item.signIn}</code></Match>
      <Match when={true}>Not available in this copy of Hydra.</Match>
    </Switch></dd>
  </>}</For></dl></Show>;
}
