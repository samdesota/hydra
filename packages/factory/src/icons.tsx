const paths: Record<string, string> = {
  plus: 'M12 5v14M5 12h14', search: 'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0Zm-1 5.5 4 4',
  board: 'M3 4h7v16H3zM14 4h7v10h-7z', list: 'M9 6h12M9 12h12M9 18h12M3 6h1M3 12h1M3 18h1',
  close: 'm6 6 12 12M18 6 6 18', chevron: 'm9 5 7 7-7 7',
  archive: 'M4 8v12h16V8M9 12h6M3 3h18v5H3z',
  cube: 'm12 3 9 5v9l-9 5-9-5V8l9-5Zm0 9v10M3 8l9 4 9-4M7 5l9 5',
  arrow: 'M5 12h14m-5-5 5 5-5 5', filter: 'M3 6h18M6 12h12M9 18h6',
  bell: 'M6 9a6 6 0 1 1 12 0c0 6 2.5 8 2.5 8h-17S6 15 6 9Zm4.3 11a2 2 0 0 0 3.4 0',
};
export function Icon(props: {name: string; size?: number}) {
  return <svg width={props.size || 16} height={props.size || 16} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={paths[props.name]}/></svg>;
}
