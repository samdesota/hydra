import type {PdfPosition} from './pdf-position';

// Messages between the shell's PDF card and its isolated reader frame.
// `url`, when present, serves `?offset=&length=` ranges straight from the browser
// process; otherwise the frame asks the host for each range.
export type PdfConnect = {type: 'hydra-pdf-connect'; runtime: string; worker: string; length: number; name: string; position: PdfPosition; zoom: number; background: string; url?: string};
// `zoom` is the board's zoom (render resolution); `scale` is the reader's own
// zoom relative to fitting the page width.
export type PdfHostMessage =
  | {type: 'range'; begin: number; data: ArrayBuffer}
  | {type: 'range-error'; message: string}
  | {type: 'zoom'; value: number}
  | {type: 'scale'; value: number}
  | {type: 'go'; page: number}
  | {type: 'find'; query: string}
  | {type: 'find-step'; direction: 1 | -1}
  | {type: 'background'; value: string};
export type PdfFindResult = {current: number; total: number; done: boolean};
export type PdfFrameMessage =
  | {type: 'range'; begin: number; end: number}
  | {type: 'ready'; pages: number; page: number}
  | {type: 'page'; value: number}
  | {type: 'position'; value: PdfPosition}
  | {type: 'scale'; value: number}
  | {type: 'find-result'; value: PdfFindResult}
  // Shortcuts pressed while the reader has focus; the toolbar lives in the host.
  | {type: 'shortcut'; action: 'find' | 'next' | 'previous' | 'escape'}
  | {type: 'error'; name: string; message: string};

// Served by the offline `hydra-pdf` source when Hydra's native file channel is
// available (its only connection is to board file ranges), else by `hydra-app`.
// The meta policy narrows either further: no network or other origins.
const bootstrap = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; worker-src blob:; img-src data: blob:; font-src data:; connect-src chrome-untrusted://hydra-files">`
  + `<script>addEventListener('message',function receive(event){var data=event.data;`
  + `if(event.source!==parent||!data||data.type!=='hydra-pdf-connect'||!event.ports[0])return;removeEventListener('message',receive);`
  + `window.hydraPdfConnect={port:event.ports[0],data:data};var script=document.createElement('script');script.textContent=data.runtime;document.body.append(script);});</script>`;
export const pdfFrameSource = (native: boolean) => `chrome-untrusted://${native ? 'hydra-pdf' : 'hydra-app'}/?` + encodeURIComponent(bootstrap);
