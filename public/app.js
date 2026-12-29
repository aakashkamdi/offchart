// Copy buttons. Each export lives as a real file next to the page, so the button
// fetches that file and puts it on the clipboard. Nothing here needs a server.
(function () {
  function flash(btn, text) {
    var old = btn.textContent;
    btn.textContent = text;
    btn.classList.add('done');
    setTimeout(function () {
      btn.textContent = old;
      btn.classList.remove('done');
    }, 1600);
  }

  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
      document.body.removeChild(ta);
      return ok;
    }
  }

  // The stamp is rendered from the timestamp the build actually used. The absolute
  // time is in the HTML; this only makes the age readable and keeps it honest as
  // the page gets older, including if the daily build ever stops.
  document.querySelectorAll('[data-built]').forEach(function (el) {
    var t = new Date(el.getAttribute('data-built'));
    if (isNaN(t.getTime())) return;
    var mins = Math.floor((Date.now() - t.getTime()) / 60000);
    var label;
    if (mins < 2) label = 'refreshed just now';
    else if (mins < 60) label = 'refreshed ' + mins + ' min ago';
    else if (mins < 60 * 36) label = 'refreshed ' + Math.floor(mins / 60) + ' h ago';
    else label = 'refreshed ' + Math.floor(mins / 1440) + ' days ago';
    el.textContent = label + ' \u00b7 ' + el.textContent.replace(/^Refreshed /, '');
  });

  document.querySelectorAll('[data-copy]').forEach(function (btn) {
    btn.addEventListener('click', async function () {
      var box = btn.closest('.ex');
      var slug = box ? box.dataset.slug : null;
      if (!slug) return;
      var kind = btn.dataset.copy;
      var base = (window.location.pathname.indexOf('/') === 0) ? '/' : '/';
      var url = base + 'export/' + slug + '.' + kind;
      try {
        var res = await fetch(url, { cache: 'no-cache' });
        if (!res.ok) throw new Error('http ' + res.status);
        var text = await res.text();
        var ok = await copy(text);
        flash(btn, ok ? 'Copied' : 'Copy failed');
      } catch (e) {
        flash(btn, 'Copy failed');
      }
    });
  });

  // ---- My playlist. One click on + keeps a track in this browser; there is no
  // account, so the list never leaves it. The engine builds its rows with row() too.
  var KEY = 'offchart-mine';
  var FIELDS = ['artist', 'title', 'artwork', 'apple_url', 'spotify', 'youtube', 'deezer', 'preview'];

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function mine() {
    try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch (e) { return []; }
  }
  function at(list, s) {
    for (var i = 0; i < list.length; i++)
      if (list[i].artist === s.artist && list[i].title === s.title) return i;
    return -1;
  }
  function link(href, label) {
    return href ? '<a class="lnk" href="' + esc(href) + '" target="_blank" rel="noopener">' + label + '</a>' : '';
  }

  function row(s, sub) {
    var d = {};
    FIELDS.forEach(function (k) { d[k] = s[k] || ''; });
    var img = d.artwork ? '<img src="' + esc(d.artwork) + '" alt="" loading="lazy" width="52" height="52">' : '';
    var li = document.createElement('li');
    li.className = 'tr norank';
    li.dataset.s = JSON.stringify(d);
    li.innerHTML =
      (d.preview ? '<button class="cov" data-preview="' + esc(d.preview) + '" aria-label="Play a 30 second preview of ' + esc(d.title) + '">' + img + '</button>'
                 : '<span class="cov">' + img + '</span>') +
      '<span class="tx"><span class="ti">' + esc(d.title) + '</span><span class="ar">' + esc(d.artist) +
      '</span><span class="mt">' + esc(sub || '') + '</span></span><span class="lk">' +
      link(d.apple_url, 'Apple') + link(d.spotify, 'Spotify') +
      link(d.youtube && 'https://www.youtube.com/watch?v=' + d.youtube, 'YouTube') +
      (d.apple_url ? '' : link(d.deezer, 'Deezer')) +
      '<button class="add" aria-label="Add ' + esc(d.title) + ' to my playlist">+</button></span>';
    return li;
  }

  // unofficial: YouTube turns this URL into a playlist of up to 50 videos, no key
  function youtubeAll(list) {
    var ids = list.map(function (s) { return s.youtube; }).filter(Boolean).slice(0, 50);
    return ids.length > 1 ? 'https://www.youtube.com/watch_videos?video_ids=' + ids.join(',') : '';
  }

  function paint() {
    var list = mine();
    var out = document.getElementById('mine-out');
    if (out) {
      out.innerHTML = list.length ? '' : '<li class="empty">Nothing here yet. Press + on any track.</li>';
      list.forEach(function (s) { out.appendChild(row(s)); });
      document.getElementById('mine-count').textContent = list.length + (list.length === 1 ? ' song' : ' songs');
      document.getElementById('mine-actions').hidden = !list.length;
      var yt = document.getElementById('mine-yt');
      yt.hidden = !youtubeAll(list);
      yt.href = youtubeAll(list);
      document.getElementById('mine-m3u').href = 'data:audio/x-mpegurl;charset=utf-8,' + encodeURIComponent(
        '#EXTM3U\n' + list.map(function (s) {
          return '#EXTINF:-1,' + s.artist + ' - ' + s.title + '\n' + s.artist + ' - ' + s.title + '.mp3';
        }).join('\n') + '\n');
    }
    document.querySelectorAll('.tr[data-s]').forEach(function (li) {
      var on = at(list, JSON.parse(li.dataset.s)) >= 0, b = li.querySelector('.add');
      b.textContent = on ? '\u2713' : '+';
      b.setAttribute('aria-pressed', on);
    });
    var nav = document.querySelector('.pl a[href="/playlists/"]');
    if (nav) nav.textContent = 'Playlists' + (list.length ? ' \u00b7 ' + list.length : '');
  }

  // ---- 30 second previews: the cover is the play button, one track at a time
  var audio = new Audio(), playing = null;

  // Deezer's preview links stop working after 15 minutes, so a song stored as
  // "deezer:<id>" gets its link when it is wanted. Deezer sends no CORS header; this
  // script callback is its documented way in for a web page, and needs no key.
  var links = {}, asked = 0;
  function resolve(p) {
    if (!/^deezer:\d+$/.test(p)) return Promise.resolve(p);
    var had = links[p];
    if (had && Date.now() - had.at < 600000) return had.url;
    var url = new Promise(function (ok, no) {
      var cb = 'dz' + (++asked), s = document.createElement('script');
      function done() { clearTimeout(late); s.remove(); window[cb] = function () {}; }
      function fail() { done(); delete links[p]; no(new Error('no preview')); }
      var late = setTimeout(fail, 8000);
      window[cb] = function (d) { if (d && d.preview) { done(); ok(d.preview); } else fail(); };
      s.onerror = fail;
      s.src = 'https://api.deezer.com/track/' + p.slice(7) + '?output=jsonp&callback=' + cb;
      document.head.appendChild(s);
    });
    links[p] = { at: Date.now(), url: url };
    return url;
  }
  // Play a preview on this audio element. Browsers only allow sound that starts inside
  // the tap, so a loop of silence holds the element open while Deezer answers.
  var SILENCE = 'data:audio/wav;base64,UklGRiQBAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQABAACA' + new Array(86).join('gICA');
  function cue(a, p) {
    var turn = a.turn = (a.turn || 0) + 1;
    a.waiting = /^deezer:/.test(p);
    if (!a.waiting) { a.loop = false; a.src = p; return a.play(); }
    a.loop = true;
    a.src = SILENCE;
    a.play().catch(function () {});
    return resolve(p).then(function (url) {
      if (a.turn !== turn) return;  // stopped, or on to another song, while waiting
      a.waiting = a.loop = false;
      a.src = url;
      return a.play();
    }, function (e) { if (a.turn === turn) { quiet(a); throw e; } });
  }
  function quiet(a) { a.turn = (a.turn || 0) + 1; a.waiting = false; a.pause(); }

  function stop() {
    quiet(audio);
    if (playing) playing.classList.remove('on');
    playing = null;
  }
  audio.addEventListener('ended', stop);

  document.addEventListener('click', function (e) {
    var t = e.target.closest('.add, [data-preview], [data-addall], #mine-clear, #mine-copy');
    if (!t) return;
    if (t.dataset.preview) {
      var again = playing === t;
      stop();
      if (again) return;
      playing = t;
      t.classList.add('on');
      cue(audio, t.dataset.preview).catch(function () { if (playing === t) stop(); });
      return;
    }
    var list = mine();
    if (t.id === 'mine-copy') {
      return copy(list.map(function (s) { return s.artist + ' - ' + s.title; }).join('\n'))
        .then(function (ok) { flash(t, ok ? 'Copied' : 'Copy failed'); });
    }
    if (t.id === 'mine-clear') {
      if (!confirm('Clear your playlist? This cannot be undone.')) return;
      list = [];
    } else if (t.matches('.add')) {
      var s = JSON.parse(t.closest('.tr').dataset.s), i = at(list, s);
      if (i < 0) list.push(s); else list.splice(i, 1);
    } else {
      t.closest('section').querySelectorAll('.tr[data-s]').forEach(function (li) {
        var x = JSON.parse(li.dataset.s);
        if (at(list, x) < 0) list.push(x);
      });
      flash(t, 'Added');
    }
    try { localStorage.setItem(KEY, JSON.stringify(list)); } catch (err) { return flash(t, 'Not saved'); }
    paint();
  });

  window.offchart = { row: row, paint: paint, youtubeAll: youtubeAll, copy: copy, flash: flash, stop: stop,
    resolve: resolve, cue: cue, quiet: quiet };
  paint();
})();
