import {For, Show, createSignal, onCleanup, onMount} from 'solid-js';
import {api} from '../../agents/src/client';
import {createCodeConsent} from './code-consent';
import {Button, Checkbox, Field, Input} from './design-system';

// Mirrors the worker's module registry catalog (packages/app-kit/server/modules.mjs).
export type ModuleEntry = {
  id: string; name: string; version?: string; description?: string; error?: string;
  contributes?: {launcher?: {title: string}[]; boardMenu?: {title: string}[]};
  installed?: {installationId: string; version: string};
  updateAvailable: boolean;
  autoUpdate: boolean;
  autoUpdated?: {from: string; to: string; at: number};
  job?: {action: 'install' | 'remove'; state: 'running' | 'failed'; error?: string; auto?: {from: string; to: string}};
};
export type ModuleCatalog = {
  registry: {repo: string; path: string; branch?: string} | null; root: string | null; modules: ModuleEntry[]; error?: string;
  /** Set for a Git address: the downloaded copy the list was read from. */
  remote?: {commit: string | null; checkedAt: number | null; refreshing: boolean; error?: string};
};

const isRemote = (repo: string) => /^[a-z][a-z0-9+.-]*:\/\//i.test(repo.trim());
const time = (value: number) => new Date(value).toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'});

const places = (module: ModuleEntry) => [
  ...(module.contributes?.launcher?.length ? ['New-tab launcher'] : []),
  ...(module.contributes?.boardMenu?.length ? ['Whiteboard menu'] : []),
];
function status(module: ModuleEntry) {
  if (module.job?.state === 'running') return module.job.action === 'remove' ? 'Removing…' : module.job.auto ? `Updating automatically to ${module.job.auto.to}…` : module.installed ? 'Updating…' : 'Installing… (validating and building)';
  if (module.error) return `Invalid: ${module.error}`;
  if (!module.installed) return `Version ${module.version} · Not installed`;
  if (module.updateAvailable) return `Installed ${module.installed.version} · ${module.version} available`;
  return module.autoUpdated ? `Installed ${module.installed.version} · updated automatically from ${module.autoUpdated.from}` : `Installed ${module.installed.version}`;
}

// Settings › Modules: point Hydra at a registry folder and install, update or
// remove the modules it lists. Module work runs in the worker; this polls while
// any job is running.
export function ModulesSettings() {
  const [catalog, setCatalog] = createSignal<ModuleCatalog>();
  const [repo, setRepo] = createSignal(''), [folder, setFolder] = createSignal(''), [branch, setBranch] = createSignal('');
  const [error, setError] = createSignal(''), [editing, setEditing] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined, disposed = false;
  function receive(value: ModuleCatalog) {
    setCatalog(value);
    if (!editing()) {setRepo(value.registry?.repo || ''); setFolder(value.registry?.path || ''); setBranch(value.registry?.branch || '');}
    clearTimeout(timer);
    if (!disposed && (value.remote?.refreshing || value.modules.some(module => module.job?.state === 'running'))) timer = setTimeout(() => void load(), 1000);
  }
  async function run(action: () => Promise<ModuleCatalog>) {
    setError('');
    try {receive(await action());}
    catch (cause) {setError(cause instanceof Error ? cause.message : String(cause));}
  }
  const consent = createCodeConsent();
  // What the user approves: a local folder, or a folder in a repository.
  const source = () => {
    const {registry, remote, root} = catalog()!;
    return remote ? `${registry!.repo}${registry!.path ? `, folder ${registry!.path}` : ''}${registry!.branch ? `, branch ${registry!.branch}` : ''}` : root;
  };
  function install(module: ModuleEntry) {
    const update = module.installed, commit = catalog()?.remote?.commit;
    consent.ask({title: `${update ? 'Update' : 'Install'} ${module.name}?`, confirm: update ? 'Update and run' : 'Install and run',
      detail: <><strong>{update ? `Version ${update.version} → ${module.version}` : `Version ${module.version}`}</strong><span>From {source()}</span>{commit ? <span>Commit {commit}</span> : undefined}</>,
      // The worker installs this commit even if the branch has moved since.
      run: () => void run(() => api<ModuleCatalog>('/modules/install', {id: module.id, consent: true, ...(commit ? {commit} : {})}))});
  }
  function setAutoUpdate(module: ModuleEntry, enabled: boolean) {
    if (!enabled) return void run(() => api<ModuleCatalog>('/modules/auto-update', {id: module.id, enabled}));
    consent.ask({title: `Update ${module.name} automatically?`, confirm: 'Turn on automatic updates',
      detail: <><strong>Every future version, without asking again</strong><span>From {source()}</span></>,
      run: () => void run(() => api<ModuleCatalog>('/modules/auto-update', {id: module.id, enabled, consent: true})),
      // The checkbox already toggled itself; reload to show the saved choice.
      cancel: () => void load()});
  }
  const load = () => run(() => api<ModuleCatalog>('/modules'));
  // Shows the last copy at once and asks a remote registry for a newer one.
  const refresh = () => run(() => api<ModuleCatalog>('/modules/refresh', {}));
  onMount(() => void refresh());
  onCleanup(() => {disposed = true; clearTimeout(timer);});
  return <section aria-label="Modules" class="modules-settings">
    <h3>Modules</h3>
    <p class="settings-description">Modules add features such as terminals. They are installed separately from Hydra, from a registry folder in a public Git repository or on this Mac.</p>
    <form class="modules-registry" classList={{'modules-registry--remote': isRemote(repo())}} onSubmit={event => {
      event.preventDefault();
      void run(() => api<ModuleCatalog>('/modules/registry', {repo: repo().trim(), path: folder().trim(), ...(isRemote(repo()) && branch().trim() ? {branch: branch().trim()} : {})})).then(() => {
        if (!error()) {setEditing(false); receive(catalog()!);}
      });
    }}>
      <Field label="Registry repository">{attrs => <Input {...attrs} value={repo()} placeholder="https://github.com/owner/repository" spellcheck={false} onInput={event => {setEditing(true); setRepo(event.currentTarget.value);}}/>}</Field>
      <Field label="Folder">{attrs => <Input {...attrs} value={folder()} placeholder="modules" spellcheck={false} onInput={event => {setEditing(true); setFolder(event.currentTarget.value);}}/>}</Field>
      <Show when={isRemote(repo())}><Field label="Branch">{attrs => <Input {...attrs} value={branch()} placeholder="Default" spellcheck={false} onInput={event => {setEditing(true); setBranch(event.currentTarget.value);}}/>}</Field></Show>
      <div class="modules-registry-actions">
        <Button type="submit" size="sm" disabled={!editing() || !repo().trim()}>Use registry</Button>
        <Button size="sm" variant="ghost" disabled={catalog()?.remote?.refreshing} onClick={() => {setEditing(false); void refresh();}}>Refresh</Button>
      </div>
    </form>
    <Show when={catalog()?.error}><p class="settings-feedback settings-error" role="alert">{catalog()!.error}</p></Show>
    <Show when={catalog()?.remote}>{remote => <Show when={remote().refreshing} fallback={<Show when={remote().error} fallback={<Show when={remote().commit}><p class="settings-note" role="status">Commit {remote().commit!.slice(0, 7)} · checked {time(remote().checkedAt!)}</p></Show>}>
      <p class="settings-feedback settings-error" role="alert">{remote().error}{remote().commit ? ` Showing the copy from ${time(remote().checkedAt!)}.` : ''}</p></Show>}>
      <p class="settings-note" role="status">{remote().commit ? 'Checking for new versions…' : 'Downloading the registry…'}</p></Show>}</Show>
    <div class="modules-list"><For each={catalog()?.modules} fallback={<Show when={catalog() && !catalog()!.error && (!catalog()!.remote || catalog()!.remote!.commit)}><p class="settings-note">{catalog()!.registry ? 'This registry lists no modules.' : 'No registry chosen. Enter a repository that contains a module registry to see its modules.'}</p></Show>}>{module => {
      const busy = () => module.job?.state === 'running';
      return <div class="module-row" data-module={module.id}>
        <div class="module-details">
          <strong>{module.name}</strong>
          <span>{status(module)}</span>
          <Show when={module.description}><p>{module.description}</p></Show>
          <Show when={places(module).length}><p class="module-places">Adds to: {places(module).join(', ')}</p></Show>
          <Show when={module.job?.state === 'failed'}><p class="settings-error module-error" role="alert">{module.job!.action === 'remove' ? 'Remove' : module.job!.auto ? `Automatic update to ${module.job!.auto.to}` : 'Install'} failed: {module.job!.error}</p></Show>
          <Show when={module.installed}><div class="module-auto-update">
            <Checkbox checked={module.autoUpdate} disabled={busy()} onChange={enabled => setAutoUpdate(module, enabled)}>Update automatically</Checkbox>
            <p>{module.autoUpdate ? 'New versions install in the background. Open tabs and cards reload in place and keep their state.' : 'New versions wait for you to choose Update.'}</p>
          </div></Show>
        </div>
        <div class="module-actions">
          <Show when={!module.installed}><Button size="sm" variant="primary" loading={busy()} disabled={busy() || !!module.error} onClick={() => install(module)}>Install</Button></Show>
          <Show when={module.installed}>
            <Show when={module.updateAvailable}><Button size="sm" variant="primary" loading={busy() && module.job?.action === 'install'} disabled={busy()} onClick={() => install(module)}>Update</Button></Show>
            <Button size="sm" variant="ghost" loading={busy() && module.job?.action === 'remove'} disabled={busy()} onClick={() => void run(() => api<ModuleCatalog>('/modules/remove', {id: module.id}))}>Remove</Button>
          </Show>
        </div>
      </div>;
    }}</For></div>
    <Show when={error()}><p class="settings-feedback settings-error" role="alert">{error()}</p></Show>
    <p class="settings-note">Installing validates and builds the module from its source; its server code runs on this computer with your permissions. Install modules only from registries you trust. Changing the registry turns automatic updates off.</p>
    {consent.view()}
  </section>;
}
