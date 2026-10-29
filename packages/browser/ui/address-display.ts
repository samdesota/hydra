/** Preserve the original spelling; only hide HTTP(S) schemes in the idle bar. */
export function addressDisplay(url: string) {
  const text = url === 'about:blank' ? '' : url.replace(/^https?:\/\//i, '');
  const plain = {text, prefix: '', domain: '', suffix: text};
  try {
    if (!new URL(url).hostname) return plain;
    const authority = /^[a-z][a-z\d+.-]*:\/\/([^/?#]*)/i.exec(url);
    if (!authority) return plain;
    const start = authority[0].length - authority[1]!.length + authority[1]!.lastIndexOf('@') + 1;
    const host = authority[1]!.slice(authority[1]!.lastIndexOf('@') + 1);
    const domain = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0]!;
    const offset = start - (url.length - text.length);
    return {text, prefix: text.slice(0, offset), domain, suffix: text.slice(offset + domain.length)};
  } catch {return plain;}
}
