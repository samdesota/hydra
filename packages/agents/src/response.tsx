import {createSignal, onCleanup} from 'solid-js';
import {Icon} from '../../browser/ui/design-system/icons';
import {Markdown} from './markdown';

export function AgentResponse(props: {text: string}) {
  const [status, setStatus] = createSignal('');
  const [copying, setCopying] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined, disposed = false;
  onCleanup(() => {disposed = true; clearTimeout(timer);});
  async function copy() {
    if (copying()) return;
    clearTimeout(timer); setStatus(''); setCopying(true);
    try {
      await navigator.clipboard.writeText(props.text);
      if (disposed) return;
      setStatus('Copied');
      timer = setTimeout(() => setStatus(''), 2000);
    } catch {
      if (!disposed) setStatus('Couldn’t copy. Try again.');
    } finally {if (!disposed) setCopying(false);}
  }
  return <div class="agent-response">
    <Markdown text={props.text}/>
    <div class="response-actions" classList={{'has-status': !!status()}} role="group" aria-label="Response actions">
      <button type="button" class="response-copy" aria-label="Copy response" title="Copy response" disabled={copying()} onClick={copy}>
        <Icon name={status() === 'Copied' ? 'check' : 'copy'} size={15}/>
      </button>
      <span role="status">{status()}</span>
    </div>
  </div>;
}
