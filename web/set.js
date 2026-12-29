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

  // Warm up, peak about two thirds in, wind down: quietest first, with every third song
  // from the top held back for the way down. A song with no energy figure sits mid-way.
  function arc(songs) {
    function e(s) { return s.energy || 5; }
    var up = songs.slice().sort(function (a, b) { return e(a) - e(b); }), down = [];
    for (var i = up.length - 2; i > 0; i -= 3) down.push(up.splice(i, 1)[0]);
    return up.concat(down);
  }
  // take up to n in order, but never the same lead artist twice in a row while another is left
  function spread(queue, n) {
    var out = [], prev = null;
    while (queue.length && out.length < n) {
      var i = queue.findIndex(function (s) { return names(s.artist)[0] !== prev; });
      var s = queue.splice(i < 0 ? 0 : i, 1)[0];
      prev = names(s.artist)[0];
      out.push(s);
    }
    return out;
  }

  // o: {charts, kinds, eras, guests, n, order}. Guest list songs go first, the rest
  // follow by chart position, and no lead artist plays twice in a row while another
  // song is left. Order 'arc' picks the same songs, then lines them up by energy.
  // Every song keeps the reason it is in the set.
  function makeSet(places, o) {
    var songs = pool(places, o.charts).filter(function (s) {
      return (!o.kinds.length || o.kinds.indexOf(s.genre) >= 0) &&
             (!o.eras.length || o.eras.indexOf(era(s)) >= 0);
    });
    songs.forEach(function (s) {
      s.guest = names(s.artist).filter(function (n) { return o.guests.indexOf(n) >= 0; })[0] || '';
      s.why = (s.guest ? 'guest list: ' + s.guest + ' \u00b7 ' : '') + s.on.join(' and ') +
        (s.n_countries > 1 ? ' \u00b7 on ' + s.n_countries + ' country charts' : '') +
        (o.order === 'arc' && s.energy ? ' \u00b7 energy ' + s.energy + ' of 10' : '');
    });
    var queue = songs.filter(function (s) { return s.guest; })
      .concat(songs.filter(function (s) { return !s.guest; }));
    var out = spread(queue, o.n);
    if (o.order === 'arc') out = spread(arc(out), o.n);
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
    draw();
    $('set-status').textContent = !q.getAll('c').length ? 'Pick at least one chart.'
      : !set.length ? 'Nothing on these charts matches. Untick a kind or a decade.'
      : (set.length === 1 ? '1 song' : set.length + ' songs, each') + ' with the reason it is here.' +
        (set.length < n ? ' That is every match: untick a kind or a decade for more.' : '') +
        (q.get('o') === 'arc' && !set.some(function (s) { return s.energy; })
          ? ' No energy figures for these songs yet, so this is chart order.' : '');
    $('set-actions').hidden = !set.length;
    var yt = window.offchart.youtubeAll(set);
    $('set-yt').hidden = !yt;
    $('set-yt').href = yt;
    var has = set.filter(function (s) { return s.youtube; }).length;
    $('set-yt').textContent = 'Open as YouTube playlist' + (has < set.length ? ' (' + has + ' of ' + set.length + ')' : '');
    history.replaceState(null, '', '?' + q);
    $('p-sum').textContent = q.getAll('c').concat(q.getAll('k'), q.getAll('e')).join(' \u00b7 ') +
      ' \u00b7 ' + set.length + ' songs';
  }
  function draw() {
    var out = $('set-out');
    out.innerHTML = '';
    set.forEach(function (s) { out.appendChild(window.offchart.row(s, s.why)); });
    window.offchart.paint();
    mark();
    if (now < 0 && set[0]) ready(set[0]);
  }

  // ---- the player: two decks, so the next preview can start under the one ending
  var FADE = 3, decks = [new Audio(), new Audio()], deck = 0, now = -1, tick = 0, solo = false;
  function mark() {
    Array.prototype.forEach.call($('set-out').children, function (li, i) {
      li.classList.toggle('playing', i === now);
    });
    $('set-play').textContent = now < 0 ? 'Play the set' : 'Stop';
    $('set-next').hidden = now < 0;
    $('p-go').textContent = now < 0 ? 'Play' : 'Stop';
    $('party').classList.toggle('live', now >= 0);
    $('p-da').className = now >= 0 && deck === 0 ? 'on' : '';
    $('p-db').className = now >= 0 && deck === 1 ? 'on' : '';
    $('p-da').textContent = 'Deck A \u00b7 ' + (now < 0 ? 'standby' : deck === 0 ? 'live' : 'up next');
    $('p-db').textContent = 'Deck B \u00b7 ' + (now < 0 ? 'standby' : deck === 1 ? 'live' : 'up next');
    var at = now < 0 ? 0 : now, s = set[at], nx = set[at + 1];
    if (!s) return;
    if ($('p-ti').textContent !== s.title) {
      $('p-ti').textContent = s.title;
      // restart the landing animation for every new song
      $('p-ti').classList.remove('land');
      void $('p-ti').offsetWidth;
      $('p-ti').classList.add('land');
    }
    $('p-ar').textContent = s.artist;
    $('p-why').textContent = s.why || 'requested';
    $('p-pos').textContent = (now < 0 ? 'First up' : 'Now playing') + ' \u00b7 ' + (at + 1) + ' of ' + set.length;
    $('p-art').src = (s.artwork || '').replace(/\d+x\d+bb/, '600x600bb');
    $('p-full').href = s.youtube ? 'https://www.youtube.com/watch?v=' + s.youtube
      : 'https://www.youtube.com/results?search_query=' + encodeURIComponent(s.artist + ' ' + s.title);
    $('p-next').textContent = nx ? 'Up next: ' + nx.title + ' \u00b7 ' + nx.artist : 'Last song of the set';
  }
  // the booth line says what the player is doing, one thing at a time
  function log(msg) {
    var el = $('p-log');
    el.textContent = msg;
    el.classList.remove('in');
    void el.offsetWidth;
    el.classList.add('in');
  }
  function halt() {
    clearInterval(tick);
    decks.forEach(window.offchart.quiet);
    $('p-bar').style.width = '0';
    now = -1;
    mark();
  }
  // fetch a song's link ahead of time, so it starts at once
  function ready(s) { if (s.preview) window.offchart.resolve(s.preview).catch(function () {}); }
  function go(i) {
    while (i < set.length && !set[i].preview) log('No preview for ' + set[i++].title + ', moving on');
    clearInterval(tick);  // a skip mid-fade must not leave the old fade running
    if (i >= set.length) { log('That was the set. Press Play to run it again.'); return halt(); }
    var was = now, old = decks[deck], fresh = solo || old.paused;
    var a = solo ? old : decks[deck = 1 - deck];
    now = i;
    mark();
    a.volume = fresh ? 1 : 0;
    log(fresh ? 'Starting with ' + set[i].title
              : 'Fading into ' + set[i].title + ' on deck ' + (deck ? 'B' : 'A'));
    if (set[i + 1]) ready(set[i + 1]);
    window.offchart.cue(a, set[i].preview).catch(function (e) {
      if (now !== i) return;  // stopped or skipped while this one was still loading
      if (e.message === 'no preview') {
        log('Deezer has no preview for ' + set[i].title + ' right now, moving on');
        return go(i + 1);
      }
      if (fresh) { log('The browser would not play ' + set[i].title + '. Press Play.'); return halt(); }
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
      if (d.waiting) return;
      if (d === decks[deck] && now >= 0 && d.duration)
        $('p-bar').style.width = (100 * d.currentTime / d.duration) + '%';
      if (!solo && d === decks[deck] && now >= 0 && now + 1 < set.length &&
          d.duration - d.currentTime < FADE) go(now + 1);
    });
    d.addEventListener('ended', function () {
      if (d === decks[deck] && now >= 0) go(now + 1);
    });
  });

  // ---- the party screen: the same player, full screen, with a request box
  function party(open) {
    $('party').hidden = !open;
    document.body.classList.toggle('partying', open);
    var fs = document.documentElement.requestFullscreen;
    if (open && fs) fs.call(document.documentElement).catch(function () {});
    if (!open && document.fullscreenElement) document.exitFullscreen().catch(function () {});
    if (open) { mark(); $('p-go').focus(); }
    else $('set-party').focus();
  }
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !$('party').hidden) party(false);
  });
  $('p-req').addEventListener('submit', function (e) {
    e.preventDefault();
    var v = $('p-req-in').value, all = pool(data.places, data.places.map(function (p) { return p.slug; }));
    var s = all.filter(function (x) { return x.title + ' \u00b7 ' + x.artist === v; })[0] ||
      all.filter(function (x) { return norm(x.title + ' ' + x.artist).indexOf(norm(v)) >= 0; })[0];
    if (!v.trim() || !s) return log(v.trim() ? 'Nothing called "' + v + '" on the charts or shelves' : 'Type a song first');
    var at = set.findIndex(function (x) { return x.title === s.title && x.artist === s.artist; });
    if (at >= 0 && at <= now) return log(s.title + ' already played in this set');
    if (at >= 0) s = set.splice(at, 1)[0];
    s.why = 'requested';
    set.splice(now + 1, 0, s);
    $('p-req-in').value = '';
    draw();
    log('Request in: ' + s.title + ' plays next');
  });

  form.addEventListener('change', function () { refresh(); });
  document.addEventListener('click', function (e) {
    var t = e.target.closest('#set-play, #set-next, #set-share, #set-party, #p-exit, #p-go, #p-skip, #p-full, [data-preview]');
    if (!t) return;
    if (t.id === 'set-party') { party(true); if (now < 0) { window.offchart.stop(); go(0); } return; }
    if (t.id === 'p-exit') return party(false);
    if (t.id === 'p-skip') { if (now >= 0) log('Skipped ' + set[now].title); return go(now + 1); }
    if (t.id === 'p-full') { halt(); return log('Playing ' + set[now < 0 ? 0 : now].title + ' in full on YouTube'); }
    if (t.id === 'p-go') t = $('set-play');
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

  function load(name) {
    return fetch('../data/' + name, { cache: 'no-cache' }).then(function (r) { return r.json(); });
  }
  // the page still works on the charts alone if the party shelves do not load
  Promise.all([load('latest.json'), load('catalogue.json').catch(function () { return { shelves: [] }; })])
    .then(function (got) {
      var d = data = got[0];
      d.places = d.places.concat(got[1].shelves);
      $('p-req-list').innerHTML = pool(d.places, d.places.map(function (p) { return p.slug; }))
        .map(function (x) { return '<option value="' + esc(x.title + ' \u00b7 ' + x.artist) + '">'; }).join('');
      var q = new URLSearchParams(location.search);
      if (!q.toString()) return refresh();
      Array.prototype.forEach.call(form.elements, function (el) {
        if (q.has(el.name)) el.checked = q.getAll(el.name).indexOf(el.value) >= 0;
      });
      refresh(q);
    })
    .catch(function () { $('set-status').textContent = 'The chart data did not load. Reload to try again.'; });
})();
