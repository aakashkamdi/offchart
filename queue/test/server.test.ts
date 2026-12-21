import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, test } from 'node:test';
import WebSocket from 'ws';
import { MOCK_TRACKS, withRetry } from '../server/catalog';
import { parse, server } from '../server/index';
import type { ServerMsg } from '../shared/protocol';

await new Promise<void>((r) => server.listen(0, r));
const port = (server.address() as AddressInfo).port;
after(() => server.close());

function client(room: string, userId: string) {
  const ws = new WebSocket(`ws://localhost:${port}/ws?room=${room}`);
  const got: ServerMsg[] = [];
  ws.on('message', (d) => got.push(JSON.parse(String(d))));
  const until = async (f: (m: ServerMsg) => boolean) => {
    for (let i = 0; i < 100; i++) {
      const m = got.find(f);
      if (m) return m;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error('timed out; got ' + JSON.stringify(got.map((m) => m.type)));
  };
  const last = <K extends ServerMsg['type']>(type: K) => got.filter((m) => m.type === type).at(-1) as Extract<ServerMsg, { type: K }>;
  const ready = new Promise((r) => ws.on('open', r)).then(() => ws.send(JSON.stringify({ type: 'hello', userId, name: userId })));
  return { ws, got, until, last, ready, send: (m: object) => ws.send(JSON.stringify(m)) };
}

test('two listeners: add, vote, skip by consensus', async () => {
  const a = client('test-room', 'alice-001'), b = client('test-room', 'bobby-002');
  await Promise.all([a.ready, b.ready]);
  await a.until((m) => m.type === 'welcome');

  a.send({ type: 'add', msgId: 'msg-000001', itemId: 'item-00001', trackId: MOCK_TRACKS[0].id });
  await a.until((m) => m.type === 'ack' && m.msgId === 'msg-000001');
  a.send({ type: 'add', msgId: 'msg-000001', itemId: 'item-00001', trackId: MOCK_TRACKS[0].id }); // resend
  b.send({ type: 'add', msgId: 'msg-000002', itemId: 'item-00002', trackId: MOCK_TRACKS[5].id });
  await b.until((m) => m.type === 'ack' && m.msgId === 'msg-000002');
  const pb = await b.until((m) => m.type === 'playback' && !!m.sync);
  assert.equal(pb.type === 'playback' && pb.sync!.trackId, MOCK_TRACKS[0].id); // first add starts at once
  assert.equal(b.last('state').room.queue.length, 1); // the resend did not add it twice

  b.send({ type: 'vote', msgId: 'msg-000003', itemId: 'item-00002', value: 1 });
  await b.until((m) => m.type === 'ack' && m.msgId === 'msg-000003');
  assert.equal(b.last('state').room.queue[0].net, 1);

  a.send({ type: 'skip', msgId: 'msg-000004', on: true });
  await a.until((m) => m.type === 'ack' && m.msgId === 'msg-000004');
  assert.equal(a.last('state').room.skip.count, 1);
  assert.equal(a.last('state').room.skip.needed, 2);
  b.send({ type: 'skip', msgId: 'msg-000005', on: true });
  await b.until((m) => m.type === 'ack' && m.msgId === 'msg-000005');
  const st = b.last('state').room;
  assert.equal(st.nowPlaying!.track.id, MOCK_TRACKS[5].id); // skipped to the next song
  assert.equal(st.skip.count, 0);

  const bad = await (async () => { a.send({ type: 'vote', msgId: 'msg-000006', itemId: 'gone-00001', value: 1 });
    return a.until((m) => m.type === 'ack' && m.msgId === 'msg-000006'); })();
  assert.equal(bad.type === 'ack' && bad.ok, false);

  a.send({ type: 'ping', t0: 123 });
  await a.until((m) => m.type === 'pong');
  a.ws.close(); b.ws.close();
});

test('search endpoint answers, and a bad message is refused', async () => {
  const r = await fetch(`http://localhost:${port}/api/search?q=neon`).then((x) => x.json());
  assert.ok(r.tracks.length >= 3 && r.tracks.every((t: { artist: string }) => t.artist === 'Neon Tiffin'));
  const l = await fetch(`http://localhost:${port}/api/resolve?link=https://x.test/track/${MOCK_TRACKS[2].id}`).then((x) => x.json());
  assert.equal(l.tracks[0].id, MOCK_TRACKS[2].id);
  assert.equal(parse('{"type":"vote","msgId":"x","itemId":"item-00001","value":1}'), null); // id too short
  assert.equal(parse('{"type":"vote","msgId":"msg-000001","itemId":"item-00001","value":5}'), null);
  assert.equal(parse('not json'), null);
});

test('withRetry backs off and gives up after 4 tries', async () => {
  let n = 0;
  const waits: number[] = [];
  const sleep = async (ms: number) => { waits.push(ms); };
  assert.equal(await withRetry(async () => { if (++n < 3) throw new Error('x'); return 'ok'; }, { sleep }), 'ok');
  n = 0; waits.length = 0;
  await assert.rejects(withRetry(async () => { n++; throw new Error('down'); }, { sleep }));
  assert.equal(n, 4);
  assert.ok(waits[0] <= 200 && waits[1] <= 400 && waits[2] <= 800);
});
