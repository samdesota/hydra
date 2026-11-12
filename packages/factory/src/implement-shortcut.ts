// Hold only a possible Factory command at the beginning of an idle prompt.
// All other input (including native Codex slash commands) remains terminal input.
export function implementShortcut(send: (data: string) => void, activate: (instructions: string) => void, preview: (text: string) => void) {
  let buffer = '', pristine = true, enabled = false;
  const clear = () => {buffer = ''; preview('');};
  return {
    enable(value: boolean) {if (enabled !== value) {enabled = value; pristine = true; if (buffer) {send(buffer); clear();}}},
    input(data: string) {
      if (/^\x1b\[\d+;\d+R$/.test(data)) {send(data); return;}
      if (enabled && pristine && data.startsWith('\x1b[200~') && data.endsWith('\x1b[201~')) {
        const pasted = buffer + data.slice(6, -6);
        if (/^\/implement(?:\s|$)/.test(pasted)) {buffer = pasted; preview(buffer); return;}
      }
      if (!buffer && (!enabled || !pristine || !data.startsWith('/'))) {
        send(data); pristine = data === '\r' || data === '\x15'; return;
      }
      for (let i = 0; i < data.length; i++) {
        const char = data[i];
        if (buffer && (char === '\x7f' || char === '\b')) {buffer = buffer.slice(0, -1); preview(buffer); continue;}
        if (buffer && char === '\x1b') {clear(); pristine = true; return;}
        if ((char === '\r' || char === '\n') && /^\/implement(?:\s|$)/.test(buffer)) {const instructions = buffer.slice(10).trim(); clear(); pristine = true; activate(instructions); return;}
        buffer += char;
        if (!'/implement'.startsWith(buffer) && !/^\/implement\s/.test(buffer)) {send(buffer + data.slice(i + 1)); clear(); pristine = char === '\r'; return;}
        preview(buffer);
      }
    },
  };
}
