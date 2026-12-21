import { test } from 'node:test';
import assert from 'node:assert/strict';
import { topVideos } from '../server/youtube';
import { MockCatalog, MOCK_TRACKS } from '../server/catalog';
import { Room } from '../server/room';

test('topVideos reads up to three search results, without repeats', () => {
  const r = (id: string) => `"videoRenderer":{"videoId":"${id}",`;
  assert.deepEqual(topVideos(r('gAjR4_CbPpQ') + r('gAjR4_CbPpQ') + r('yydNF8tuVmU') + r('aaaaaaaaaaa') + r('bbbbbbbbbbb')),
    ['gAjR4_CbPpQ', 'yydNF8tuVmU', 'aaaaaaaaaaa']);
  assert.deepEqual(topVideos('<html>nothing here</html>'), []);
});

test('the playing song carries its video once found, and each song is looked up once', async () => {
  const asked: string[] = [];
  const room = new Room('yt-test', new MockCatalog({ latencyMs: 0 }), async (artist, title) => {
    asked.push(`${artist} ${title}`);
    return ['gAjR4_CbPpQ'];
  });
  const sent: any[] = [];
  const ws = { readyState: 1, OPEN: 1, send: (m: string) => sent.push(JSON.parse(m)) } as any;
  room.join(ws, 'user-aaaaaa', 'Asha');
  await room.handle(ws, { type: 'add', msgId: 'msg-000001', itemId: 'item-00001', trackId: MOCK_TRACKS[0].id });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(room.view().nowPlaying?.youtubeIds, ['gAjR4_CbPpQ']);
  assert.deepEqual(sent.filter((m) => m.type === 'state').at(-1).room.nowPlaying.youtubeIds, ['gAjR4_CbPpQ']);
  await room.handle(ws, { type: 'add', msgId: 'msg-000002', itemId: 'item-00002', trackId: MOCK_TRACKS[1].id });
  await room.handle(ws, { type: 'add', msgId: 'msg-000003', itemId: 'item-00003', trackId: MOCK_TRACKS[1].id }); // refused: queued
  assert.equal(asked.length, 2);
});
