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
  }

  // ---- the player
  // Two decks, so the next track can come up under the one that is ending. Each track
  // starts at its cut rather than at the top of the video, and stops when the cut ends.
  // A track with no video id falls back to its 30 second preview, which has no cut.
  // iOS blocks volume control on an embedded video, and a phone has no room to show two
  // videos, so there one deck plays and we cut instead of fading.
  var FADE = 3, now = -1, tick = 0, live = 'A', preloaded = -1;
  var players = {}, ready = {}, pending = {}, apiQueue = [], apiReady = false;
  var IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
            (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var audio = new Audio(), mount = document.createElement('div');

  // the videos stay in one place on screen: moving an iframe would reload it
  mount.className = 'dock';
  mount.setAttribute('role', 'region');
  mount.setAttribute('aria-label', 'YouTube player');
  document.body.appendChild(mount);
  function oneDeck() { return IOS || window.innerWidth < 760; }

  function fmt(t) {
    t = Math.max(0, Math.round(t || 0));
    return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0');
  }
  // a track's cut: where it starts and where it stops. No cut means play it through.
  function cutOf(s) {
    var a = typeof s.entry === 'number' ? s.entry : 0;
    var b = typeof s.exit === 'number' ? s.exit : 0;
    if (!b || b <= a + 10) b = a + 55;
    return { start: a, end: b };
  }
  function withApi(fn) {
    if (apiReady) return fn();
    if (window.YT && window.YT.Player) {
      apiReady = true;
      return apiQueue.splice(0).concat([fn]).forEach(function (f) { try { f(); } catch (e) {} });
    }
    apiQueue.push(fn);
    if (document.getElementById('yt-api')) return;
    var s = document.createElement('script');
    s.id = 'yt-api';
    s.src = 'https://www.youtube.com/iframe_api';
    // if the player never arrives, say so instead of waiting in silence
    s.onerror = function () { log('YouTube did not load. The previews still play; reopen the set to retry.'); };
    setTimeout(function () {
      if (!apiReady) log('YouTube is slow or blocked here. The previews still play.');
    }, 12000);
    document.head.appendChild(s);
    window.onYouTubeIframeAPIReady = function () {
      apiReady = true;
      apiQueue.splice(0).forEach(function (f) { try { f(); } catch (e) {} });
    };
  }
  function player(side) {
    if (players[side]) return players[side];
    var box = document.createElement('div');
    mount.appendChild(box);
    players[side] = new YT.Player(box, {
      width: '356', height: '200',
      playerVars: { rel: 0, playsinline: 1, origin: location.origin },
      events: {
        onReady: function (e) {
          ready[side] = true;
          try { e.target.setVolume(100); } catch (err) {}
          (pending[side] || []).splice(0).forEach(function (f) { try { f(e.target); } catch (err) {} });
        },
        onError: function () {
          if (side !== live || now < 0) return;
          log('That video will not play here, moving on');
          go(now + 1);
        }
      }
    });
    return players[side];
  }
  // a brand new player cannot be told to load anything until it is ready, so hold the
  // instruction until onReady fires
  function whenReady(side, fn) {
    if (ready[side] && players[side]) return fn(players[side]);
    (pending[side] = pending[side] || []).push(fn);
  }
  function stopAll() {
    clearInterval(tick);
    pending = {};
    Object.keys(players).forEach(function (k) {
      try { players[k].pauseVideo(); } catch (e) {}
    });
    try { audio.pause(); } catch (e) {}
  }
  // ramp one deck up and the other down over FADE seconds
  function crossfade(into, outOf) {
    var t0 = Date.now(), a = players[into], b = outOf ? players[outOf] : null;
    var ramp = setInterval(function () {
      var f = Math.min(1, (Date.now() - t0) / (FADE * 1000));
      try {
        if (a) a.setVolume(Math.round(f * 100));
        if (b) b.setVolume(Math.round((1 - f) * 100));
      } catch (e) {}
      if (f === 1) {
        clearInterval(ramp);
        try { if (b) b.pauseVideo(); } catch (e) {}
      }
    }, 80);
  }
  function startTick() {
    clearInterval(tick);
    tick = setInterval(function () {
      if (now < 0) return;
      var s = set[now];
      if (!s) return;
      var c = cutOf(s), t;
      if (s.youtube) {
        var p = players[live];
        if (!p || !p.getCurrentTime) return;
        t = p.getCurrentTime() || 0;
        if (preloaded !== now + 1 && now + 1 < set.length && c.end - t <= FADE + 1) preload();
        if (t >= c.end - 0.35) return go(now + 1);
      } else {
        t = audio.currentTime || 0;
      }
      var span = Math.max(1, c.end - c.start);
      var frac = (t - c.start) / span;
      var pct = Math.max(0, Math.min(100, frac * 100)) + '%';
      $('p-bar').style.width = pct;
    }, 150);
  }
  // load the next track onto the other deck while this one is still playing
  function preload() {
    var nx = set[now + 1];
    if (!nx || !nx.youtube || oneDeck()) return;
    preloaded = now + 1;
    var other = live === 'A' ? 'B' : 'A';
    withApi(function () {
      var c = cutOf(nx);
      player(other);
      whenReady(other, function (p) {
        try {
          p.loadVideoById({ videoId: nx.youtube, startSeconds: c.start });
          p.pauseVideo();
          p.setVolume(0);
        } catch (e) {}
      });
    });
  }
  function mark() {
    Array.prototype.forEach.call($('set-out').children, function (li, i) {
      li.classList.toggle('playing', i === now);
    });
    $('set-play').textContent = now < 0 ? 'Play the set' : 'Stop';
    $('set-next').hidden = now < 0;
    $('p-go').textContent = now < 0 ? 'Play' : 'Stop';
    $('party').classList.toggle('live', now >= 0);
    document.body.classList.toggle('docked', now >= 0 && !!set[now].youtube);
    mount.dataset.live = live;
    $('p-da').className = now >= 0 && live === 'A' ? 'on' : '';
    $('p-db').className = now >= 0 && live === 'B' ? 'on' : '';
    $('p-da').textContent = 'Deck A \u00b7 ' + (now < 0 ? 'standby' : live === 'A' ? 'live' : 'up next');
    $('p-db').textContent = 'Deck B \u00b7 ' + (now < 0 ? 'standby' : live === 'B' ? 'live' : 'up next');
    var at = now < 0 ? 0 : now, s = set[at], nx = set[at + 1];
    if (!s) return;
    if ($('p-ti').textContent !== s.title) {
      $('p-ti').textContent = s.title;
      $('p-ti').classList.remove('land');
      void $('p-ti').offsetWidth;
      $('p-ti').classList.add('land');
    }
    var c = cutOf(s);
    $('p-ar').textContent = s.artist;
    $('p-why').textContent = (s.why || 'requested') +
      (s.youtube ? ' \u00b7 starts at ' + fmt(c.start) + ', ' + fmt(c.end - c.start) + ' long'
                 : ' \u00b7 30 second preview');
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
    stopAll();
    $('p-bar').style.width = '0';
    now = -1;
    preloaded = -1;
    mark();
  }
  function go(i) {
    while (i < set.length && !set[i].youtube && !set[i].preview) {
      log('Nothing to play for ' + set[i].title + ', moving on');
      i++;
    }
    if (i >= set.length) { log('That was the set. Press Play to run it again.'); return halt(); }
    var was = now, s = set[i], prev = was >= 0 ? set[was] : null;
    var fade = was >= 0 && !oneDeck() && prev && prev.youtube && s.youtube;
    var out = fade ? live : null;
    if (fade) live = live === 'A' ? 'B' : 'A';
    now = i;
    mark();
    startTick();
    if (s.youtube) {
      var c = cutOf(s), side = live;
      withApi(function () {
        player(side);
        whenReady(side, function (p) {
          if (now !== i) return; // stopped or skipped while YouTube was loading
          try {
            if (fade && preloaded === i) p.seekTo(c.start, true);
            else p.loadVideoById({ videoId: s.youtube, startSeconds: c.start });
            p.setVolume(fade ? 0 : 100);
            p.playVideo();
          } catch (e) {}
          if (fade) crossfade(side, out);
          log((fade ? 'Fading into ' : 'Starting ') + s.title + ' at ' + fmt(c.start) +
              ' on deck ' + side + (oneDeck() ? ' \u00b7 one deck here, so it cuts' : ''));
        });
      });
    } else {
      try { if (players[live]) players[live].pauseVideo(); } catch (e) {}
      audio.src = s.preview;
      audio.volume = 1;
      audio.play().catch(function () {
        if (now !== i) return;
        log('The browser would not play ' + s.title + '. Press Play.');
        halt();
      });
      log('Preview of ' + s.title + ', no cut for this one');
    }
  }
  audio.addEventListener('ended', function () { if (now >= 0 && !set[now].youtube) go(now + 1); });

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
    if (!v.trim() || !s) return log(v.trim() ? 'Nothing called "' + v + '" on today\'s charts' : 'Type a song first');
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

  fetch('../data/latest.json', { cache: 'no-cache' })
    .then(function (r) { return r.json(); })
    .then(function (d) {
      data = d;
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
