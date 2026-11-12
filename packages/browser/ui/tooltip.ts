// Styled tooltips for the sidebar. Controls opt in with `data-tooltip` (plus an
// optional `data-shortcut`); plain `title` attributes inside the sidebar regions
// are adopted so native and styled tooltips never double up. The tooltip is a
// manual popover so it renders above embedded Chromium surfaces.
const REGIONS = '.sidebar, .sidebar-header';
// Near-instant, like the prototype; the short delay skips controls the pointer only crosses.
const DELAY = 100, WARM = 600, GAP = 6, IDLE = 3000;

export function installTooltips(root: ShadowRoot) {
  const tip = document.createElement('div');
  tip.className = 'hydra-tooltip'; tip.setAttribute('popover', 'manual');
  root.append(tip);
  let owner: HTMLElement | null = null, timer = 0, hiddenAt = 0, lastMove = 0, idle = 0;
  // The shell gets no pointer events once the pointer is over an embedded page,
  // so a tooltip that sees no movement for a while hides on its own.
  root.addEventListener('pointermove', () => {lastMove = performance.now();}, {passive: true});
  const target = (node: EventTarget | null) => {
    const element = node instanceof Element ? node.closest<HTMLElement>('[data-tooltip], [title]') : null;
    if (!element || !element.closest(REGIONS)) return null;
    // Adopt native titles so only the styled tooltip shows.
    if (element.hasAttribute('title')) {element.dataset.tooltip = element.getAttribute('title') || ''; element.removeAttribute('title');}
    return element.dataset.tooltip ? element : null;
  };
  function place(element: HTMLElement) {
    const box = element.getBoundingClientRect(), own = tip.getBoundingClientRect();
    const side = element.dataset.tooltipSide || (box.bottom + GAP + own.height > innerHeight - 8 ? 'top' : 'bottom');
    let left = box.left + box.width / 2 - own.width / 2, top = side === 'top' ? box.top - GAP - own.height : box.bottom + GAP;
    if (side === 'right') {left = box.right + GAP; top = box.top + box.height / 2 - own.height / 2;}
    tip.style.left = `${Math.round(Math.max(8, Math.min(left, innerWidth - own.width - 8)))}px`;
    tip.style.top = `${Math.round(Math.max(8, top))}px`;
  }
  function show(element: HTMLElement) {
    if (!element.isConnected || root.querySelector('.item-drag-layer')) return;
    owner = element;
    tip.replaceChildren(element.dataset.tooltip || '');
    if (element.dataset.shortcut) {const key = document.createElement('kbd'); key.textContent = element.dataset.shortcut; tip.append(key);}
    // Only a visible tooltip carries the role, so other tooltips (drag hints) stay unambiguous.
    tip.setAttribute('role', 'tooltip');
    if (!tip.matches(':popover-open')) tip.showPopover();
    place(element);
    lastMove = performance.now(); clearInterval(idle);
    idle = window.setInterval(() => {if (performance.now() - lastMove > IDLE && !owner?.matches(':focus-visible')) hide();}, 250);
  }
  function hide() {
    clearTimeout(timer); timer = 0; clearInterval(idle);
    if (owner) hiddenAt = performance.now();
    owner = null;
    tip.removeAttribute('role');
    if (tip.matches(':popover-open')) tip.hidePopover();
  }
  function schedule(element: HTMLElement) {
    if (element === owner) return;
    clearTimeout(timer);
    // Moving between controls shows the next tooltip at once, like native toolbars.
    // Regions with their own `data-tooltip-delay` (favorite tiles) always wait it out.
    const own = Number(element.closest<HTMLElement>('[data-tooltip-delay]')?.dataset.tooltipDelay);
    const warm = owner || performance.now() - hiddenAt < WARM;
    if (owner) hide();
    timer = window.setTimeout(() => show(element), own || (warm ? 0 : DELAY));
  }
  root.addEventListener('pointerover', event => {
    const element = target(event.target);
    if (element) schedule(element);
    else if (owner || timer) hide();
  });
  // Leaving for a non-tooltip area hides; pointerover handles moving between controls.
  root.addEventListener('pointerout', event => {if (!target((event as PointerEvent).relatedTarget)) hide();});
  root.addEventListener('focusin', event => {
    const element = target(event.target);
    if (element?.matches(':focus-visible')) schedule(element); else hide();
  });
  root.addEventListener('focusout', hide);
  for (const type of ['pointerdown', 'keydown', 'wheel']) root.addEventListener(type, hide, true);
  window.addEventListener('blur', hide);
  return {hide};
}
