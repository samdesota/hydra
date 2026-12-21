/** Pages agents may open: http(s) and about:blank, never chrome://, file:// or other schemes. */
export const webUrl = url => typeof url === 'string' && /^(https?:|about:blank$)/.test(url);
