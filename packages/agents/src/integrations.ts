import {createSignal} from 'solid-js';
import {api} from './client';

const [available, setAvailable] = createSignal(false);
let known = false;
/** Whether to offer integrations: not in a release build, which has no Google client, unless the user set one up. */
export function integrationsAvailable() {
  if (!known) {
    known = true;
    // Older fixtures and workers leave `available` out.
    void api<{available?: boolean}>('/accounts').then(value => setAvailable(value.available !== false), () => {known = false;});
  }
  return available;
}
