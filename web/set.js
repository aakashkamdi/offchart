// Set: tell it the room, get an ordered set from the charts we hold, then hear the
// 30 second previews back to back, each fading into the next. Self-check: node test_set.js
(function () {
  function norm(s) {
    return (s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();
  }
  // shortcut: the same split build.py uses, so a band with "&" in its name counts as
  // two people; upgrade when the snapshot carries the credited artists as a list.
  function names(credit) { return (credit || '').split(/,\s+|\s+&\s+/); }
  function era(s) {
    var y = +(s.released || '').slice(0, 4);
    return !y ? '' : y < 2000 ? 'Before 2000' : Math.floor(y / 10) * 10 + 's';
  }

  // One entry per song across the chosen charts, best chart position first.
  function pool(places, charts) {
    var seen = {}, out = [];
    places.forEach(function (p) {
      if (charts.indexOf(p.slug) < 0) return;
      p.songs.forEach(function (s) {
        var k = norm(s.artist) + '|' + norm(s.title), e = seen[k];
        if (!e) out.push(e = seen[k] = Object.assign({}, s, { on: [] }));
        e.on.push('#' + s.rank + ' in ' + p.name);
        e.rank = Math.min(e.rank, s.rank);
      });
    });
    return out.sort(function (a, b) { return a.rank - b.rank; });
  }

  // o: {charts, kinds, eras, guests, n, order}. Guest list songs go first, the rest
  // follow by chart position, and no lead artist plays twice in a row while another
  // song is left. Every song keeps the reason it is in the set.
  function makeSet(places, o) {
    var songs = pool(places, o.charts).filter(function (s) {
      return (!o.kinds.length || o.kinds.indexOf(s.genre) >= 0) &&
             (!o.eras.length || o.eras.indexOf(era(s)) >= 0);
    });
    songs.forEach(function (s) {
      s.guest = names(s.artist).filter(function (n) { return o.guests.indexOf(n) >= 0; })[0] || '';
      s.why = (s.guest ? 'guest list: ' + s.guest + ' \u00b7 ' : '') + s.on.join(' and ') +
        (s.n_countries > 1 ? ' \u00b7 on ' + s.n_countries + ' country charts' : '');
    });
    var queue = songs.filter(function (s) { return s.guest; })
      .concat(songs.filter(function (s) { return !s.guest; }));
    var out = [], prev = null;
    while (queue.length && out.length < o.n) {
      var i = queue.findIndex(function (s) { return names(s.artist)[0] !== prev; });
      var s = queue.splice(i < 0 ? 0 : i, 1)[0];
      prev = names(s.artist)[0];
      out.push(s);
    }
    return o.order === 'up' ? out.reverse() : out;
  }

  if (typeof document === 'undefined') { module.exports = makeSet; return; }

  var form = document.getElementById('set-form'), data = null, set = [];
  if (!form) return;
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  }

  // [[label, songs], ...] most songs first
  function counts(songs, labels) {
    var c = {};
    songs.forEach(function (s) {
      labels(s).forEach(function (l) { if (l) c[l] = (c[l] || 0) + 1; });
    });
    return Object.keys(c).map(function (l) { return [l, c[l]]; })
      .sort(function (a, b) { return b[1] - a[1] || (a[0] < b[0] ? -1 : 1); });
  }
  function fill(id, name, items, want) {
    $(id).innerHTML = items.map(function (it) {
      return '<label class="pick"><input type="checkbox" name="' + name + '" value="' + esc(it[0]) +
        '"' + (want.getAll(name).indexOf(it[0]) >= 0 ? ' checked' : '') + '><span>' + esc(it[0]) +
        ' <b>' + it[1] + '</b></span></label>';
    }).join('') || '<span class="empty">Nothing to pick on these charts.</span>';
  }

  // The form is the state: its fields are the link, and the link fills the form.
  function refresh(want) {
    halt();
    want = want || new URLSearchParams(new FormData(form));
    var songs = pool(data.places, want.getAll('c'));
    fill('set-kinds', 'k', counts(songs, function (s) { return [s.genre]; }), want);
    fill('set-eras', 'e', counts(songs, function (s) { return [era(s)]; }), want);
    fill('set-guests', 'g', counts(songs, function (s) { return names(s.artist); })
      .filter(function (c) { return c[1] > 1; }).slice(0, 12), want);
    var q = new URLSearchParams(new FormData(form)), n = +q.get('n') || 20;
    set = makeSet(data.places, { charts: q.getAll('c'), kinds: q.getAll('k'), eras: q.getAll('e'),
      guests: q.getAll('g'), n: n, order: q.get('o') });
    var out = $('set-out');
    out.innerHTML = '';
    set.forEach(function (s) { out.appendChild(window.offchart.row(s, s.why)); });
    window.offchart.paint();
    $('set-status').textContent = !q.getAll('c').length ? 'Pick at least one chart.'
      : !set.length ? 'Nothing on these charts matches. Untick a kind or a decade.'
      : (set.length === 1 ? '1 song' : set.length + ' songs, each') + ' with the reason it is here.' +
        (set.length < n ? ' That is every match: untick a kind or a decade for more.' : '');
    $('set-actions').hidden = !set.length;
    var yt = window.offchart.youtubeAll(set);
    $('set-yt').hidden = !yt;
    $('set-yt').href = yt;
    history.replaceState(null, '', '?' + q);
  }

  // ---- the player: two decks, so the next preview can start under the one ending
  var FADE = 3, decks = [new Audio(), new Audio()], deck = 0, now = -1, tick = 0, solo = false;
  function mark() {
    Array.prototype.forEach.call($('set-out').children, function (li, i) {
      li.classList.toggle('now', i === now);
    });
    $('set-play').textContent = now < 0 ? 'Play the set' : 'Stop';
    $('set-next').hidden = now < 0;
  }
  function halt() {
    clearInterval(tick);
    decks.forEach(function (d) { d.pause(); });
    now = -1;
    mark();
  }
  function go(i) {
    while (i < set.length && !set[i].preview) i++;
    if (i >= set.length) return halt();
    var was = now, old = decks[deck], fresh = solo || old.paused;
    var a = solo ? old : decks[deck = 1 - deck];
    now = i;
    mark();
    a.src = set[i].preview;
    a.volume = fresh ? 1 : 0;
    a.play().catch(function () {
      if (now !== i) return;  // stopped or skipped while this one was still loading
      if (fresh) return halt();
      // the second deck was refused (some phones want a tap for each player): keep
      // to the deck that is playing and change songs when it ends, without the fade
      clearInterval(tick);
      solo = true;
      deck = 1 - deck;
      old.volume = 1;
      now = was;
      mark();
    });
    if (fresh) return;
    var t0 = Date.now();
    clearInterval(tick);
    tick = setInterval(function () {
      var f = Math.min(1, (Date.now() - t0) / (FADE * 1000));
      a.volume = f;
      old.volume = 1 - f;
      if (f === 1) { clearInterval(tick); old.pause(); }
    }, 100);
  }
  decks.forEach(function (d) {
    d.addEventListener('timeupdate', function () {
      if (!solo && d === decks[deck] && now >= 0 && now + 1 < set.length &&
          d.duration - d.currentTime < FADE) go(now + 1);
    });
    d.addEventListener('ended', function () {
      if (d === decks[deck] && now >= 0) go(now + 1);
    });
  });

  form.addEventListener('change', function () { refresh(); });
  document.addEventListener('click', function (e) {
    var t = e.target.closest('#set-play, #set-next, #set-share, [data-preview]');
    if (!t) return;
    if (t.id === 'set-share') {
      return window.offchart.copy(location.href).then(function (ok) {
        window.offchart.flash(t, ok ? 'Link copied' : 'Copy failed');
      });
    }
    if (t.id === 'set-next') return go(now + 1);
    var playing = now >= 0;
    halt();
    if (t.id === 'set-play' && !playing) { window.offchart.stop(); go(0); }
  });

  fetch('../data/latest.json', { cache: 'no-cache' })
    .then(function (r) { return r.json(); })
    .then(function (d) {
      data = d;
      var q = new URLSearchParams(location.search);
      if (!q.toString()) return refresh();
      Array.prototype.forEach.call(form.elements, function (el) {
        if (q.has(el.name)) el.checked = q.getAll(el.name).indexOf(el.value) >= 0;
      });
      refresh(q);
    })
    .catch(function () { $('set-status').textContent = 'The chart data did not load. Reload to try again.'; });
})();
