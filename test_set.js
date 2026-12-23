// Self-check for the set ordering. Run: node test_set.js
var assert = require('assert');
var makeSet = require('./web/set.js');

function s(rank, artist, title, genre, released) {
  return { rank: rank, artist: artist, title: title, genre: genre, released: released, n_countries: 1 };
}
var places = [
  { slug: 'a', name: 'A', songs: [s(1, 'Asha', 'One', 'Pop', '2026-01-01'), s(2, 'Asha', 'Two', 'Pop', '2026-01-01'),
                                  s(3, 'Bela & Asha', 'Three', 'Folk', '1999-01-01'), s(4, 'Chen', 'Four', 'Pop', '2015-01-01')] },
  { slug: 'b', name: 'B', songs: [s(1, 'Chen', 'Four', 'Pop', '2015-01-01'), s(2, 'Dev', 'Five', 'Folk', '2021-01-01')] }
];
function run(o) {
  return makeSet(places, Object.assign({ charts: ['a', 'b'], kinds: [], eras: [], guests: [], n: 20, order: 'down' }, o));
}
function titles(o) { return run(o).map(function (x) { return x.title; }); }

// one entry for a song on two charts, at its best position, with both reasons;
// Asha is never twice in a row while another song is left
assert.deepStrictEqual(titles({}), ['One', 'Four', 'Two', 'Five', 'Three']);
assert.strictEqual(run({})[1].why, '#4 in A and #1 in B');
// only the chosen charts, kinds and decades
assert.deepStrictEqual(titles({ charts: ['b'] }), ['Four', 'Five']);
assert.deepStrictEqual(titles({ kinds: ['Folk'] }), ['Five', 'Three']);
assert.deepStrictEqual(titles({ eras: ['Before 2000', '2010s'] }), ['Four', 'Three']);
// guest list songs go in first, whoever leads the credit
assert.deepStrictEqual(titles({ guests: ['Bela'], n: 2 }), ['Three', 'One']);
assert.ok(/^guest list: Bela/.test(run({ guests: ['Bela'] })[0].why));
// length, and biggest song last
assert.deepStrictEqual(titles({ n: 2, order: 'up' }), ['Four', 'One']);
// by energy: warm up, peak about two thirds in, wind down; the unknown one sits mid-way
var en = { One: 9, Two: 2, Four: 6, Five: 4 };
places.forEach(function (p) { p.songs.forEach(function (x) { x.energy = en[x.title] || 0; }); });
assert.deepStrictEqual(titles({ order: 'arc' }), ['Two', 'Five', 'Three', 'One', 'Four']);
assert.ok(/energy 9 of 10$/.test(run({ order: 'arc' })[3].why));
assert.ok(!/energy/.test(run({})[0].why + run({ order: 'arc' })[2].why));
// when only one artist is left, the set still fills
assert.deepStrictEqual(titles({ charts: ['a'], eras: ['2020s'] }), ['One', 'Two']);
console.log('ok');
