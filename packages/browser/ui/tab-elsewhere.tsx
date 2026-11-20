import {createSignal} from 'solid-js';
import {Button} from './design-system';

/**
 * Stands in for a page that another Hydra window renders. A page lives in one
 * window at a time; it returns by itself once that window stops showing it.
 */
export function TabElsewhere(props: {bring: () => Promise<unknown>; compact?: boolean}) {
  const [busy, setBusy] = createSignal(false);
  const bring = () => {
    if (busy()) return;
    setBusy(true);
    props.bring().finally(() => setBusy(false));
  };
  return <div class="tab-elsewhere" classList={{compact: !!props.compact}} role="status">
    <p>This tab is rendered in another window.</p>
    <Button variant="secondary" size="sm" loading={busy()} onClick={bring}>Bring to this window</Button>
  </div>;
}
