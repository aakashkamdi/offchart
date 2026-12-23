// Tune: the correction queue. Only tracks the build could not place confidently.
// A vote here proposes a cut; five listeners agreeing is what moves it, and the page
// says so rather than implying one vote does anything on its own.
(function () {
  var card = document.getElementById('tune-card');
  if (!card) return;
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  }
  function fmt(t) {
    t = Math.max(0, Math.round(t || 0));
    return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0');
  }
  function done() {
    try { return JSON.parse(localStorage.getItem('offchart.tuned') || '[]'); } catch (e) { return []; }
  }
  function markDone(k) {
    var d = done(); d.push(k);
    try { localStorage.setItem('offchart.tuned', JSON.stringify(d.slice(-500))); } catch (e) {}
  }
  // a random name for this browser, so five people means five browsers and not one
  function voter() {
    var v = null;
    try { v = localStorage.getItem('offchart.voter'); } catch (e) {}
    if (!v) {
      v = Math.random().toString(36).slice(2) + Date.now().toString(36);
      try { localStorage.setItem('offchart.voter', v); } catch (e) {}
    }
    return v;
  }

  var queue = [], at = 0, track = null, player = null, ready = false, apiReady = false;
  var listened = 0, gate = 6, timer = 0, step = 'start', pickedStart = null, pickedEnd = null, worker = '';
  var pendingLoad = null;
  var votes = {}, last = 0;

  function withApi(fn) {
    if (apiReady) return fn();
    if (window.YT && window.YT.Player) { apiReady = true; return fn(); }
    if (document.getElementById('yt-api')) return;
    var s = document.createElement('script');
    s.id = 'yt-api'; s.src = 'https://www.youtube.com/iframe_api';
    document.head.appendChild(s);
    window.onYouTubeIframeAPIReady = function () { apiReady = true; fn(); };
  }
  function cut() {
    var a = typeof track.entry === 'number' ? track.entry : 0;
    var b = typeof track.exit === 'number' ? track.exit : 0;
    if (!b || b <= a + 10) b = a + 55;
    return { start: a, end: b };
  }
  // what the listener has actually settled on: their dragged positions if they dragged,
  // the cut the track came with otherwise
  function now() {
    var c = cut();
    return {
      start: typeof pickedStart === 'number' ? pickedStart : c.start,
      end: typeof pickedEnd === 'number' ? pickedEnd : c.end
    };
  }
  // how many listeners already agree on this track's open proposal, if any
  function showAgree() {
    if (!worker || !track) return;
    fetch(worker.replace(/\/$/, '') + '/votes?keys=' + encodeURIComponent(track.key))
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        var v = d && d.votes && d.votes[track.key];
        if (!v || !v.agree) return;
        $('t-vote').innerHTML = '<b>' + v.agree + ' of 5</b> listeners already agree on a cut here: ' +
          fmt(v.entry) + ' to ' + fmt(v.exit) + '. Confirm it, or drag to propose another.';
      })
      .catch(function () {});
  }
  function say(msg) { $('t-where').innerHTML = msg; }
  function setButtons() {
    var can = listened >= gate;
    $('t-yes').disabled = !can;
    $('t-fix').disabled = !can;
    $('t-yes').textContent = step === 'start' ? "That's the start" : 'Yes, end there';
    $('t-fix').textContent = step === 'start' ? 'Not quite, drag it' : 'Not quite, drag it';
  }
  function tickBar() {
    if (!player || !player.getCurrentTime) return;
    var c = cut(), t = player.getCurrentTime() || 0, span = Math.max(1, c.end - c.start);
    $('t-bar').style.width = Math.max(0, Math.min(100, (t - c.start) / span * 100)) + '%';
    if (listened < gate && player.getPlayerState && player.getPlayerState() === 1) {
      listened += 0.25;
      setButtons();
    }
  }
  function load(i) {
    at = i;
    track = queue[at];
    if (!track) {
      $('tune-status').textContent = 'That is the whole queue. Thank you.';
      card.hidden = true;
      return;
    }
    card.hidden = false;
    listened = 0; step = 'start'; picked = null;
    clearInterval(timer);
    $('t-scrub').hidden = true;
    $('t-pos').textContent = (at + 1) + ' of ' + queue.length + ' \u00b7 ' +
      (track.source === 'youtube' ? 'mashup, no lyrics' : 'no timed lyrics');
    $('t-title').textContent = track.title;
    $('t-artist').textContent = track.artist;
    $('t-play').textContent = 'Start listening';
    $('t-bar').style.width = '0';
    say('Listen first: six seconds before the buttons work.');
    setButtons();
    $('t-vote').innerHTML = '';
    showAgree();
    withApi(function () {
      var c = cut();
      if (!player) {
        player = new YT.Player('t-player', {
          width: '100%', height: '100%',
          playerVars: { controls: 0, disablekb: 1, rel: 0, playsinline: 1, origin: location.origin },
          events: {
            onReady: function (e) {
              ready = true;
              try { e.target.setVolume(100); } catch (err) {}
              if (pendingLoad) { var f = pendingLoad; pendingLoad = null; try { f(e.target); } catch (err) {} }
            },
            onError: function () { say('That video will not play here. Skip it.'); }
          }
        });
      } else if (ready) {
        player.loadVideoById({ videoId: track.youtube, startSeconds: Math.max(0, c.start - 5) });
        player.pauseVideo();
      } else {
        pendingLoad = function (p) {
          p.loadVideoById({ videoId: track.youtube, startSeconds: Math.max(0, c.start - 5) });
          p.pauseVideo();
        };
      }
    });
  }
  function play() {
    withApi(function () {
      var c = cut();
      if (!ready) {
        pendingLoad = function (p) {
          p.loadVideoById({ videoId: track.youtube, startSeconds: Math.max(0, c.start - 5) });
          p.playVideo();
        };
        return;
      }
      player.loadVideoById({ videoId: track.youtube, startSeconds: Math.max(0, c.start - 5) });
      player.playVideo();
      clearInterval(timer);
      timer = setInterval(tickBar, 250);
      $('t-play').textContent = 'Pause';
      say('Proposed: starts at <b>' + fmt(c.start) + '</b>. Is that where it kicks in?');
    });
  }
  function pause() {
    withApi(function () {
      if (player && ready) player.pauseVideo();
      clearInterval(timer);
      $('t-play').textContent = 'Start listening';
    });
  }
  function drag(on) {
    $('t-scrub').hidden = !on;
    if (!on) return;
    var c = now(), dur = track.duration || 600;
    $('t-scrub').max = dur;
    $('t-scrub').value = step === 'start' ? c.start : c.end;
    $('t-scrub').oninput = function () {
      var v = +this.value;
      if (step === 'start') {
        pickedStart = v;
        // keep the window a real cut: move the end along if the start went past it
        if (typeof pickedEnd !== 'number' || pickedEnd <= v + 20) {
          pickedEnd = Math.min(dur, v + 56);
        }
      } else {
        pickedEnd = v;
      }
      withApi(function () {
        if (!ready) return;
        player.seekTo(Math.max(0, v - (step === 'start' ? 4 : 8)), true);
        player.playVideo();
      });
      say(step === 'start'
        ? 'Starting at <b>' + fmt(v) + '</b>. Drag again, or confirm.'
        : 'Ending at <b>' + fmt(v) + '</b>. Hear the run up, then confirm.');
    };
  }
  function next() {
    if (step === 'start') {
      step = 'end';
      drag(false);
      var c = now();
      say('Ends at <b>' + fmt(c.end) + '</b>. Good place to stop, before it slows down?');
      withApi(function () {
        if (!ready) return;
        player.seekTo(Math.max(0, c.end - 8), true);
        player.playVideo();
      });
      setButtons();
      return;
    }
    send();
  }
  function send() {
    var c = now();
    if (!worker) {
      $('t-vote').innerHTML = 'Voting is not connected on this build yet, so your answer is not being counted. Nothing was sent.';
      return;
    }
    if (c.end - c.start < 20) {
      $('t-vote').innerHTML = 'A cut has to be at least twenty seconds long. Drag the end further out.';
      step = 'end';
      drag(true);
      return;
    }
    var body = { key: track.key, entry: c.start, exit: c.end, voter: voter() };
    fetch(worker.replace(/\/$/, '') + '/propose', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    }).then(function (r) { return r.json(); }).then(function (d) {
      if (d && d.accepted) {
        $('t-vote').innerHTML = 'Five listeners agreed. This cut is now the one offchart plays, ' +
          'from the next build onward.';
      } else {
        $('t-vote').innerHTML = 'Recorded. <b>' + (d.agree || 0) + ' of 5</b> listeners agree so far. ' +
          'Until five do, the proposed cut stays as it is.';
      }
      markDone(track.key);
      setTimeout(function () { load(at + 1); }, 1800);
    }).catch(function () {
      $('t-vote').innerHTML = 'The vote store did not answer, so nothing was counted. Try again later.';
    });
  }

  $('t-play').addEventListener('click', function () {
    if (this.textContent === 'Pause') return pause();
    play();
  });
  $('t-yes').addEventListener('click', function () { next(); });
  $('t-fix').addEventListener('click', function () { drag(true); });
  $('t-skip').addEventListener('click', function () { pause(); load(at + 1); });

  fetch('../data/tune.json', { cache: 'no-cache' })
    .then(function (r) { return r.json(); })
    .then(function (d) {
      var seen = done();
      queue = (d.tracks || []).filter(function (t) {
        return t.youtube && seen.indexOf(t.key) < 0;
      });
      $('tune-status').textContent = queue.length
        ? queue.length + ' to go through. Each one takes about half a minute.'
        : 'Nothing waiting: every track the build could place, it placed.';
      if (!queue.length) return;
      load(0);
      return fetch('../data/config.json', { cache: 'no-cache' })
        .then(function (r) { return r.ok ? r.json() : {}; })
        .then(function (c) { worker = (c && c.cuts_worker) || ''; showAgree(); })
        .catch(function () { worker = ''; });
    })
    .catch(function () {
      $('tune-status').textContent = 'The queue did not load. Reload to try again.';
    });
})();
