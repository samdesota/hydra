import {access} from 'node:fs/promises';
export async function codexExecutable() {
  const bundled = '/Applications/ChatGPT.app/Contents/Resources/codex';
  return process.env.FACTORY_CODEX_BIN || (process.platform === 'darwin' && await access(bundled).then(() => true, () => false) ? bundled : 'codex');
}
