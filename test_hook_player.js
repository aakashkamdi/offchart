'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const makeQueue = require('./web/hook-player');
const a = { youtube: 'abcdefghijk', title: 'A', artist: 'First' };
const b = { youtube: 'ABCDEFGHIJK', title: 'B', artist: 'Second' };

test('preserves selected order, skips missing rows and removes video duplicates', () => {
  assert.deepEqual(makeQueue([b, {}, a, b, { youtube: 'wrong' }], {}).map(x => x.id),
    [b.youtube, a.youtube]);
});

test('uses verified cue bounds, keeps empty cue at zero, and never mutates charts', () => {
  Object.freeze(a);
  assert.deepEqual(makeQueue([a, b], { [a.youtube]: { start: 40, end: 78 } }), [
    { id: a.youtube, title: 'A', artist: 'First', start: 40, end: 78 },
    { id: b.youtube, title: 'B', artist: 'Second', start: 0, end: undefined }
  ]);
  assert.deepEqual(makeQueue([a], { [a.youtube]: { start: -3, end: 12 } })[0].start, 0);
  assert.equal(makeQueue([a], { [a.youtube]: { start: 40, end: 12 } })[0].end, undefined);
});

test('cues first without autoplay, advances on end, and ignores events after close', async () => {
  const fs = require('node:fs');
  const vm = require('node:vm');
  function element() {
    return { handlers: {}, hidden: true, disabled: true,
      addEventListener(name, fn) { this.handlers[name] = fn; },
      click() { this.handlers.click(); }, focus() {}, appendChild() {}, replaceChildren() {},
      setAttribute() {} };
  }
  const nodes = Object.fromEntries(['host', 'status', 'resume', 'next', 'stop', 'link']
    .map(name => ['.hook-' + name, element()]));
  const panel = element(), button = element();
  panel.querySelector = selector => nodes[selector];
  let events, initial, advanced, destroyed = false, previewStops = 0;
  let init;
  const window = { YT: { PlayerState: { PLAYING: 1, ENDED: 0 },
    Player: function (_node, config) {
      events = config.events;
      init = () => events.onReady();
      this.getIframe = element;
      this.cueVideoById = cue => { initial = cue; };
      this.loadVideoById = cue => { advanced = cue; };
      this.playVideo = () => events.onStateChange({data: 1});
      this.stopVideo = () => {};
      this.destroy = () => { destroyed = true; };
    }
  }};
  const output = fs.readFileSync(require.resolve('./web/hook-player'), 'utf8');
  vm.runInNewContext(output, { window, document: { createElement: element }, location: {origin: 'https://example.test'},
    setTimeout, clearTimeout, setInterval, clearInterval });
  window.offchartHookPlayer.bind(panel, button, () => [a, b], () => { previewStops++; });
  button.click();
  await Promise.resolve();
  init();
  assert.equal(previewStops, 1);
  assert.equal(initial.videoId, a.youtube);
  assert.equal(advanced, undefined);
  nodes['.hook-resume'].click();
  assert.match(nodes['.hook-status'].textContent, /Playing 1\/2/);
  events.onStateChange({data: 0});
  await new Promise(r => setTimeout(r, 5));
  assert.equal(advanced.videoId, b.youtube);
  nodes['.hook-stop'].click();
  assert.ok(destroyed && panel.hidden);
  events.onAutoplayBlocked();
  assert.match(nodes['.hook-status'].textContent, /Loading: B/);
});
