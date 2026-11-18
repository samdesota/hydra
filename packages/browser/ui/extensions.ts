import {createSignal, onCleanup, onMount} from 'solid-js';

// Chromium renders each extension action as a <webui-browser-extension> inside
// the upstream extensions bar's shadow root. Each element owns its click, context
// menu and popup anchoring, so Hydra moves the real elements into its own slots
// (favorite tiles and the sidebar menu) instead of re-implementing actions.
// `hasIcon` is false for actions Chrome keeps off its toolbar: Chromium sends no icon for those.
export type ExtensionAction = {id: string; name: string; element: HTMLElement; hasIcon: boolean};
// A native context menu item as provided by patch 0030 (extensions_bar.mojom MenuItem).
export type NativeMenuItem = {commandId: number; type: 'command' | 'check' | 'radio' | 'separator' | 'submenu' | 'title';
  label: string; enabled: boolean; checked: boolean; children: NativeMenuItem[]};
type RawMenuItem = {commandId: number; type: number; label: string; enabled: boolean; checked: boolean; children: RawMenuItem[]};
type BarHandler = {getContextMenu?: (id: string) => Promise<{items: RawMenuItem[]}>; executeContextMenuCommand?: (id: string, command: number) => void};
const MENU_TYPES = ['command', 'check', 'radio', 'separator', 'submenu', 'title'] as const;
const toItem = (raw: RawMenuItem): NativeMenuItem => ({...raw, type: MENU_TYPES[raw.type] || 'command', children: (raw.children || []).map(toItem)});
const TAG = 'webui-browser-extension', BAR = 'webui-browser-extensions-bar';

export function createExtensionHost(app: HTMLElement & {shadowRoot: ShadowRoot}) {
  const [actions, setActions] = createSignal<ExtensionAction[]>([]);
  // Until the browser has sent the full list (patch 0034), an empty or partial
  // list means "still loading", not "not installed".
  const [ready, setReady] = createSignal(false);
  const known = new Map<string, HTMLElement>();
  const bar = () => app.shadowRoot.querySelector<HTMLElement>('#extensionsBar');
  // Chromium 160 identifies each button by an ExtensionActionId union; only
  // `extensionId` actions are extensions (not the request-access button).
  // Older builds set `extensionId` directly on the element.
  const idOf = (element: HTMLElement) => {
    const button = element as unknown as {actionId?: {extensionId?: string | null}; extensionId?: string};
    return String(button.actionId?.extensionId || button.extensionId || '');
  };
  function refresh() {
    const host = bar();
    if (host && (host.hasAttribute('initialized') || !('initialized' in host))) setReady(true);
    for (const element of bar()?.shadowRoot?.querySelectorAll<HTMLElement>(TAG) || []) {
      const id = idOf(element); if (id) known.set(id, element);
    }
    // Chromium removes the element when an extension is uninstalled, wherever it is hosted.
    for (const [id, element] of known) if (!element.isConnected) known.delete(id);
    const next = [...known].map(([id, element]) => ({id, element, hasIcon: element.hasAttribute('visible'),
      name: element.getAttribute('aria-label') || element.dataset.tooltip || element.getAttribute('title') || 'Extension'}))
      .sort((a, b) => a.name.localeCompare(b.name));
    const current = actions();
    if (next.length !== current.length || next.some((row, i) => row.id !== current[i].id || row.name !== current[i].name || row.hasIcon !== current[i].hasIcon)) setActions(next);
  }
  // Return a hosted element to the bar so it stays connected for Chromium's updates.
  function release(element: HTMLElement) {
    const root = bar()?.shadowRoot;
    if (root && element.isConnected) root.insertBefore(element, root.querySelector('#extensionsMenuButton'));
  }
  onMount(() => {
    const observer = new MutationObserver(records => {
      if (records.some(record => (record.type === 'attributes' && [TAG, BAR].includes((record.target as Element).localName)) || [...record.addedNodes, ...record.removedNodes].some(node => node instanceof Element && node.localName === TAG))) refresh();
    });
    const watch = () => {
      const root = bar()?.shadowRoot;
      if (root) observer.observe(root, {childList: true, attributes: true, subtree: true, attributeFilter: ['aria-label', 'visible']});
      // Hosted buttons live in the shell's tree; watch them for name and icon changes too.
      observer.observe(app.shadowRoot, {childList: true, subtree: true, attributes: true, attributeFilter: ['aria-label', 'visible', 'initialized']});
      refresh();
    };
    // The bar creates its shadow root on upgrade; wait for it once.
    if (bar()?.shadowRoot) watch(); else customElements.whenDefined(BAR).then(() => requestAnimationFrame(watch));
    onCleanup(() => observer.disconnect());
  });
  // The bar's Mojo handler; patch 0030 adds menu-as-data calls to it.
  const handler = () => (bar() as unknown as {handler?: BarHandler} | null)?.handler;
  return {
    actions,
    /** Whether `actions` is complete; before that, missing extensions may still be loading. */
    ready,
    element: (id: string) => known.get(id),
    /** Forward surrounding tile clicks through Chromium's existing action button. */
    click(id: string, event: MouseEvent) {
      const element = known.get(id);
      // Icon clicks already reached the native button. This also prevents the
      // forwarded click from activating it again when it bubbles to the tile.
      if (!element || event.composedPath().includes(element)) return;
      element.shadowRoot?.querySelector<HTMLElement>('cr-button')?.click();
    },
    /** Whether the browser can provide extension context menus as data. */
    canReadMenus: () => typeof handler()?.getContextMenu === 'function',
    async menu(id: string) {return ((await handler()?.getContextMenu?.(id))?.items || []).map(toItem);},
    runMenuCommand(id: string, command: number) {handler()?.executeContextMenuCommand?.(id, command);},
    /** Pin in Chrome's toolbar model, which is what makes Chromium send the action's icon. */
    async pinForIcon(id: string) {
      const action = actions().find(row => row.id === id);
      if (!action || action.hasIcon || !this.canReadMenus()) return;
      const pin = (await this.menu(id)).find(item => item.commandId === 2);
      if (pin?.enabled) this.runMenuCommand(id, 2);
    },
    /** Move the extension's real toolbar button into `slot`; returns an undo for cleanup. */
    host(slot: HTMLElement, id: string) {
      const element = known.get(id);
      if (!element) return () => {};
      slot.append(element);
      return () => {if (element.parentNode === slot) release(element);};
    },
    /** A static copy of the extension icon, for drag previews. */
    icon(element: HTMLElement) {
      const icon = document.createElement('icon-from-table') as HTMLElement & {iconHandle?: unknown};
      icon.iconHandle = (element as unknown as {iconHandle?: unknown}).iconHandle;
      icon.className = 'extension-icon-copy';
      return icon;
    },
  };
}
export type ExtensionHost = ReturnType<typeof createExtensionHost>;
