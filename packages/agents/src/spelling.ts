import {api} from './client';
export async function checkSpelling(word: string, context: string, signal: AbortSignal): Promise<string[]> {
  const {id} = await api<{id: string}>('/spelling', {word, context});
  const route = `/spelling/${id}`;
  const cancel = () => {void api(route, {cancel: true}).catch(() => {});};
  signal.addEventListener('abort', cancel, {once: true});
  try {
    for (;;) {
      signal.throwIfAborted();
      const result = await api<{status: string; code?: string; corrections?: string[]}>(route);
      signal.throwIfAborted();
      if (result.status === 'done') return result.corrections ?? [];
      if (result.status !== 'pending') throw new Error(result.code === 'authentication'
        ? 'Claude sign-in expired. Run “claude auth login”.'
        : result.code === 'api_authentication' ? 'Spelling API key rejected. Check Settings.'
        : result.code === 'configuration' ? 'Configure the spelling provider in Settings.'
        : result.code === 'timeout' ? 'Spelling check timed out. Try again.' : 'Spelling unavailable. Try again.');
      await new Promise<void>(resolve => setTimeout(resolve, 150));
    }
  } finally {signal.removeEventListener('abort', cancel); if (signal.aborted) cancel();}
}
