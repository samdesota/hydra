export async function reviewRequest(req, res, service, token, pathname) {
  if (!pathname.startsWith('/api/reviews/')) return false;
  const match = pathname.match(/^\/api\/reviews\/([0-9a-f-]{36})\/(diff|live-diff|retry|refresh|prepare-merge|merge|(?:round-[0-9a-f-]{36}-)?screenshot-\d+\.png)$/);
  if (!match) {res.writeHead(404).end(); return true;}
  const [, id, action] = match;
  // Images are same-origin resources, like the existing task screenshots.
  if (req.method === 'GET' && action.endsWith('.png')) {
    try {res.setHeader('Content-Type', 'image/png'); res.end(await service.image(id, action));}
    catch {res.writeHead(404).end();} return true;
  }
  res.setHeader('Content-Type', 'application/json');
  if (req.headers['x-factory-token'] !== token) {res.writeHead(401).end(JSON.stringify({error: 'Refresh Factory to reconnect.'})); return true;}
  try {
    if (action === 'diff' && req.method === 'GET') res.end(JSON.stringify(await service.diff(id)));
    else if (action === 'live-diff' && req.method === 'GET') res.end(JSON.stringify(await service.liveDiff(id)));
    else if (action === 'refresh' && req.method === 'POST') res.end(JSON.stringify(await service.refresh(id)));
    else if (action === 'retry' && req.method === 'POST') {await service.retry(id); res.end('{}');}
    else if (action === 'prepare-merge' && req.method === 'POST') res.end(JSON.stringify(await service.prepareMerge(id)));
    else if (action === 'merge' && req.method === 'POST') {
      let body = '', size = 0;
      for await (const chunk of req) {size += chunk.length; if (size > 32768) throw new Error('Request too large.'); body += chunk;}
      res.end(JSON.stringify(await service.merge(id, JSON.parse(body))));
    }
    else res.writeHead(405).end('{}');
  } catch (error) {res.writeHead(400).end(JSON.stringify({error: error.message}));}
  return true;
}
