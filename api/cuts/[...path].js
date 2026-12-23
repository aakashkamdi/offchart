// The vote store, reached through the site's own address.
//
// The Worker that holds the cuts answers on a host that belongs to the account it
// runs on. Nothing on this site should need to know that address, so the page calls
// /api/cuts/... here and this forwards the request. The destination is configuration
// (CUTS_WORKER_URL), never a file in the repository.
//
// Nothing is cached: a vote must be read back as it was written.

const HOP_HEADERS = ['host', 'connection', 'content-length', 'accept-encoding'];

module.exports = async function handler(req, res) {
  const base = (process.env.CUTS_WORKER_URL || '').replace(/\/+$/, '');
  res.setHeader('cache-control', 'no-store');
  if (!base) {
    res.status(503).json({ error: 'the vote store is not configured on this deployment' });
    return;
  }

  const parts = req.query.path;
  const tail = Array.isArray(parts) ? parts.join('/') : parts || '';
  const query = req.url.includes('?') ? '?' + req.url.slice(req.url.indexOf('?') + 1) : '';
  const target = base + '/' + tail + query;

  const headers = {};
  for (const [k, v] of Object.entries(req.headers || {})) {
    if (!HOP_HEADERS.includes(k.toLowerCase()) && v) headers[k] = v;
  }
  delete headers['x-forwarded-host'];

  const init = { method: req.method, headers };
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    init.body = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
    headers['content-type'] = 'application/json';
  }

  try {
    const upstream = await fetch(target, init);
    const text = await upstream.text();
    res.status(upstream.status);
    res.setHeader('content-type', upstream.headers.get('content-type') || 'application/json');
    res.send(text);
  } catch (e) {
    res.status(502).json({ error: 'the vote store did not answer' });
  }
};
