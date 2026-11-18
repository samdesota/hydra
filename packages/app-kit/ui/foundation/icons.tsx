import type {JSX} from 'solid-js';
export type IconName = 'edit' | 'trash' | 'plus' | 'minus' | 'close' | 'search' | 'sun' | 'moon' | 'monitor' | 'arrow' | 'check' | 'chevron' | 'settings' | 'grid' | 'sliders' | 'type' | 'layers' | 'bell' | 'copy' | 'external' | 'folder' | 'folder-open' | 'folder-plus' | 'globe' | 'book' | 'more' | 'warning' | 'reload' | 'new-tab' | 'hierarchy' | 'board-add' | 'import' | 'highlight' | 'menu' | 'history' | 'download' | 'puzzle' | 'pin' | 'back' | 'calendar' | 'star' | 'user' | 'image' | 'filter' | 'note' | 'inbox' | 'terminal' | 'minimize' | 'float' | 'sidebar' | 'subtab' | 'paperclip' | 'file';
const paths: Record<IconName, () => JSX.Element> = {
  back: () => <path d="m15 5-7 7 7 7"/>,
  minimize: () => <path d="M7 12h10"/>,
  // A pane with two tabs above it.
  subtab: () => <><path d="M3 9h18v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/><path d="M3 9V5.5A1.5 1.5 0 0 1 4.5 4h5A1.5 1.5 0 0 1 11 5.5V9M13 9V5.5A1.5 1.5 0 0 1 14.5 4h5A1.5 1.5 0 0 1 21 5.5V9"/></>,
  // A window with its left column split off.
  sidebar: () => <><rect x="3" y="4.5" width="18" height="15" rx="2"/><path d="M9.5 4.5v15"/></>,
  // A window floating above a page.
  float: () => <><rect x="3" y="5" width="14" height="11" rx="2"/><rect x="9" y="10" width="12" height="9" rx="2"/></>,
  calendar: () => <><rect x="3.5" y="5" width="17" height="15.5" rx="2"/><path d="M3.5 10h17M8 3v4m8-4v4"/></>,
  star: () => <path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.8-5.2-2.8-5.2 2.8 1-5.8-4.3-4.1 5.9-.8Z"/>,
  user: () => <><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></>,
  paperclip: () => <path d="m20.5 11.5-8.4 8.4a5.3 5.3 0 0 1-7.5-7.5l8.4-8.4a3.5 3.5 0 0 1 5 5l-8.4 8.4a1.8 1.8 0 0 1-2.5-2.5l7.8-7.8"/>,
  file: () => <><path d="M6 3h8l5 5v13H6Z"/><path d="M14 3v5h5"/></>,
  image: () => <><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m3 17 5-4 4 3 3-2 6 5"/></>,
  filter: () => <path d="M4 6h16M7 12h10M10 18h4"/>,
  note: () => <><path d="M6 3h9l4 4v14H6Z"/><path d="M14 3v5h5M9 12h7m-7 4h5"/></>,
  terminal: () => <><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="m7.5 9.5 3 2.5-3 2.5M12.5 15H17"/></>,
  inbox: () => <><path d="M3 13h5l1.5 3h5l1.5-3h5"/><path d="M5.5 5h13L21 13v6H3v-6Z"/></>,
  highlight: () => <><path d="m9 15-3 3v2h4l3-3"/><path d="m9 15 8-8 3 3-8 8Z"/><path d="M15 21h6"/></>,
  menu: () => <path d="M4 7h16M4 12h16M4 17h16"/>,
  pin: () => <path d="M15 3l6 6-4 2-3 3 .5 4-1.5 1.5-8-8L6.5 6l4 .5 3-3ZM8 16l-5 5"/>,
  history: () => <><path d="M3.5 12a8.5 8.5 0 1 0 2.5-6M3.5 4v4.5H8"/><path d="M12 8v4l3 2"/></>,
  download: () => <path d="M12 4v11m-5-5 5 5 5-5M5 20h14"/>,
  puzzle: () => <path d="M5 8h3.5a2 2 0 1 1 4 0H16v3.5a2 2 0 1 1 0 4V19h-3.5a2 2 0 1 0-4 0H5v-3.5a2 2 0 1 0 0-4Z"/>,
  import: () => <><path d="M12 3v12m-5-5 5 5 5-5"/><path d="M4 17v4h16v-4"/></>,
  'board-add': () => <><path d="M9 18H3V3h18v7"/><rect x="12" y="13" width="9" height="8" rx="1.5"/><path d="M8 7h5m-2-2 2 2-2 2M7 12h2"/></>,
  hierarchy: () => <><rect x="9" y="3" width="6" height="5" rx="1"/><rect x="3" y="16" width="6" height="5" rx="1"/><rect x="15" y="16" width="6" height="5" rx="1"/><path d="M12 8v4M6 16v-4h12v4"/></>,
  'new-tab': () => <><rect x="4" y="3" width="16" height="18" rx="3"/><path d="M12 8v8m-4-4h8"/></>,
  reload: () => <><path d="M20 7v5h-5M20 12a8 8 0 1 0-2 5M20 12l-3-5"/></>,
  edit: () => <><path d="m15 4 5 5M4 20l5-1L21 7a2 2 0 0 0-5-5L4 14Z"/></>,
  trash: () => <><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7"/></>,
  plus: () => <path d="M12 5v14M5 12h14"/>, close: () => <path d="m6 6 12 12M18 6 6 18"/>, minus: () => <path d="M5 12h14"/>,
  search: () => <><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/></>,
  sun: () => <><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/></>,
  moon: () => <path d="M20.4 14.7A8.5 8.5 0 0 1 9.3 3.6a8.5 8.5 0 1 0 11.1 11.1Z"/>,
  monitor: () => <><rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/></>,
  arrow: () => <path d="M4 12h16m-6-6 6 6-6 6"/>, check: () => <path d="m5 12 4 4L19 6"/>,
  chevron: () => <path d="m8 5 7 7-7 7"/>, settings: () => <><path d="m9 3-1 3-3 1-2 3 2 2-1 3 2 3 3-1 2 3h3l1-3 3-1 2-3-2-2 1-3-2-3-3 1-2-3Z"/><circle cx="11.5" cy="11.5" r="3"/></>,
  grid: () => <><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></>,
  // A letter A in a rounded square: text appearance.
  type: () => <><rect x="3.5" y="3.5" width="17" height="17" rx="3"/><path d="m8 16.5 4-9 4 9M9.4 13.4h5.2"/></>,
  sliders: () => <><path d="M4 7h16M4 17h16"/><rect x="7" y="4" width="4" height="6" rx="1"/><rect x="14" y="14" width="4" height="6" rx="1"/></>,
  layers: () => <><path d="m12 3 10 5-10 5L2 8Zm-10 9 10 5 10-5M2 16l10 5 10-5"/></>,
  bell: () => <><path d="M5 16h14l-2-3V9a5 5 0 0 0-10 0v4Zm5 4h4"/></>,
  copy: () => <><rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 8V3H3v12h5"/></>,
  external: () => <><path d="M14 3h7v7m0-7L10 14M10 3H3v18h18v-7"/></>,
  'folder-plus': () => <><path d="M21 11V9a2 2 0 0 0-2-2h-7l-2-3H5a2 2 0 0 0-2 2v13h9M18 14v8m-4-4h8"/></>,
  'folder-open': () => <><path d="M3 19V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v2"/><path d="M3 19l3-8h17l-3 8Z"/></>,
  folder: () => <path d="M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v10H3Z"/>,
  globe: () => <><circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/></>,
  book: () => <><path d="M4 4.5A3.5 3.5 0 0 1 7.5 3H12v17H7.5A3.5 3.5 0 0 0 4 21.5Z"/><path d="M20 4.5A3.5 3.5 0 0 0 16.5 3H12v17h4.5a3.5 3.5 0 0 1 3.5 1.5Z"/></>,
  more: () => <><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></>,
  warning: () => <><path d="m12 3 10 18H2Z M12 9v5m0 3v.1"/></>,
};
// Names that come from data (for example an app manifest) must be checked.
export function isIconName(value: unknown): value is IconName {return typeof value === 'string' && Object.hasOwn(paths, value);}
export function Icon(props: {name: IconName; size?: number; class?: string}) {
  return <svg class={`ds-icon ${props.class || ''}`} width={props.size || 18} height={props.size || 18} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{paths[props.name]()}</svg>;
}
