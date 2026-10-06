import {createSignal, onCleanup, onMount, Show} from 'solid-js';

export function CaptureWidget(props: {endpoint?: string; context?: () => string}) {
  const endpoint = () => props.endpoint || 'http://127.0.0.1:4310';
  const [open, setOpen] = createSignal(false), [busy, setBusy] = createSignal('');
  const [image, setImage] = createSignal<{id: string; preview: string}>();
  const [description, setDescription] = createSignal('');
  const [error, setError] = createSignal(''), [created, setCreated] = createSignal('');
  let dialog!: HTMLDialogElement;
  let opener: HTMLElement | null = null;
  let token = '';
  let context = '';
  onCleanup(() => dialog?.close());
  const show = () => {setOpen(true); dialog.showModal();};
  const close = () => {dialog.close(); setOpen(false); opener?.focus();};
  function activate() {
    if (busy() || open()) return;
    opener = (dialog.getRootNode() as Document | ShadowRoot).activeElement as HTMLElement | null;
    if (image()) show(); else void capture();
  }
  onMount(() => {
    const key = (event: KeyboardEvent) => {
      if (event.code !== 'KeyT' || !event.ctrlKey || !event.altKey || !event.shiftKey || !event.metaKey) return;
      event.preventDefault(); event.stopPropagation();
      if (!event.repeat) activate();
    };
    window.addEventListener('keydown', key, true);
    window.addEventListener('factory-capture', activate);
    onCleanup(() => {
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('factory-capture', activate);
    });
  });
  async function request(route: string, body?: unknown) {
    const config = await fetch(endpoint() + '/api/config');
    if (!config.ok) throw new Error('Cannot connect to Factory. Start it with npm run factory.');
    token = (await config.json()).token;
    const response = await fetch(endpoint() + route, {method: 'POST', headers: {'Content-Type': 'application/json', 'X-Factory-Token': token}, body: JSON.stringify(body || {})});
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Factory could not complete the request.');
    return result;
  }
  async function capture() {
    setError(''); setCreated(''); const nextContext = (props.context?.() || '').slice(0, 2000);
    // Hide the widget before the native selection overlay appears.
    dialog?.close(); setOpen(false); setBusy('Select an area or press Space to capture a window…');
    try {setImage(await request('/api/capture')); context = nextContext;}
    catch (cause) {setError(cause instanceof TypeError ? 'Cannot connect to Factory. Start it with npm run factory.' : String((cause as Error).message));}
    finally {setBusy(''); show();}
  }
  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!image() || !description().trim() || busy()) return;
    setBusy('Generating task…'); setError(''); close();
    try {
      const result = await request('/api/capture/task', {id: image()!.id, description: description(), context});
      setCreated(`FAC-${result.number} · ${result.title}`); setImage(undefined); setDescription('');
    } catch (cause) {setError(cause instanceof TypeError ? 'Connection lost. Retry to check whether the task was saved.' : String((cause as Error).message));}
    finally {setBusy('');}
  }
  return <div class="factory-capture-widget">
    <Show when={!open() && (busy() || created() || error())}>
      <div class="fc-notification" role={error() ? 'alert' : 'status'} aria-live="polite">
        <Show when={busy()}><span class="fc-spinner" aria-hidden="true"/><span>{busy()}</span></Show>
        <Show when={!busy() && created()}><span>Created {created()}</span><a href={endpoint()} target="_blank" rel="noreferrer">Open Factory ↗</a><button type="button" aria-label="Dismiss notification" onClick={() => setCreated('')}>×</button></Show>
        <Show when={!busy() && error()}><span>Generation needs attention. Your draft is kept in this window.</span><button type="button" onClick={show}>Review & retry</button></Show>
      </div>
    </Show>
    <dialog ref={dialog} class="fc-dialog" aria-label="Capture task" onCancel={event => {event.preventDefault(); close();}}>
      <form onSubmit={submit}>
        <header><strong>Capture task</strong><button type="button" aria-label="Close capture" disabled={!!busy()} onClick={close}>×</button></header>
        <Show when={created()} fallback={<>
          <Show when={image()} fallback={<button type="button" class="fc-retake" disabled={!!busy()} onClick={capture}>Take screenshot</button>}>
            <div class="fc-image"><img src={image()?.preview} alt="Screenshot to attach to the task"/><button type="button" disabled={!!busy()} onClick={capture}>Retake</button></div>
          </Show>
          <label for="factory-capture-description">What would you like to change?</label>
          <textarea autofocus id="factory-capture-description" rows="4" maxlength="4000" placeholder="Describe the change…" value={description()} disabled={!!busy()} onInput={e => setDescription(e.currentTarget.value)}/>
          <p class="fc-hint">Factory uses Codex to turn your screenshot and notes into a task.</p>
        </>}>
          <div class="fc-success" role="status"><span>Task created</span><strong>{created()}</strong><a href={endpoint()} target="_blank" rel="noreferrer">Open Factory ↗</a></div>
        </Show>
        <Show when={error()}><p class="fc-error" role="alert">{error()}</p></Show>
        <footer><Show when={created()} fallback={<><button type="button" disabled={!!busy()} onClick={close}>Close</button><button class="fc-primary" type="submit" disabled={!!busy() || !image() || !description().trim()}>{busy() || 'Create task'}</button></>}><button class="fc-primary" type="button" onClick={close}>Done</button></Show></footer>
      </form>
    </dialog>
  </div>;
}
