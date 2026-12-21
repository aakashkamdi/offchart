import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { DeezerCatalog, linkId, UpstreamError } from '../server/catalog';

test('DeezerCatalog maps tracks, caches search hits, and reads Deezer errors', async () => {
  const hits: string[] = [];
  const fake = createServer((req, res) => {
    hits.push(req.url!);
    const body = req.url!.startsWith('/search') ? { data: [{ id: 3135556, title: 'Harder', duration: 226, artist: { name: 'Daft Punk' } }] }
      : req.url === '/track/42' ? { error: { type: 'DataException', message: 'no data', code: 800 } }
      : { error: { type: 'Exception', message: 'Quota limit exceeded', code: 4 } };
    res.end(JSON.stringify(body));
  }).listen(0);
  const dz = new DeezerCatalog(`http://localhost:${(fake.address() as any).port}`);
  try {
    const [t] = await dz.search('daft punk');
    assert.deepEqual([t.id, t.title, t.artist, t.durationMs, t.energy], ['3135556', 'Harder', 'Daft Punk', 226000, undefined]);
    assert.equal((await dz.get('3135556'))?.title, 'Harder');           // from the cache
    assert.deepEqual(await dz.search('  '), []);
    assert.equal(await dz.get('42'), null);                             // 800: no such track
    assert.equal(await dz.get('not-a-number'), null);
    await assert.rejects(dz.get('7'), UpstreamError);                   // quota: retryable
    assert.deepEqual(hits, ['/search/track?limit=12&q=daft%20punk', '/track/42', '/track/7']);
    assert.equal(linkId('https://www.deezer.com/en/track/3135556?utm=x'), '3135556');
  } finally { fake.close(); }
});
