// The chart engine supplies the order. The player only chooses playable video cues.
(function () {
  'use strict';

  function makeQueue(songs, cueTable) {
    var seen = new Set(), out = [];
    songs.forEach(function (song) {
      var id = song.youtube;
      if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{11}$/.test(id) || seen.has(id)) return;
      seen.add(id);
      var c = Object.hasOwn(cueTable, id) ? cueTable[id] : null, start = 0, end;
      if (c && Number.isFinite(c.start) && c.start >= 0) {
        start = c.start;
        if (Number.isFinite(c.end) && c.end > start) end = c.end;
      }
      out.push({ id: id, title: String(song.title || id), artist: String(song.artist || ''),
        start: start, end: end });
    });
    return out;
  }

  if (typeof module !== 'undefined' && module.exports) { module.exports = makeQueue; return; }

  // Fill this with timestamps you verified against the exact official upload.
  // Shape: 'VIDEO_ID': { start: 42, end: 85 }, where times are in seconds.
  // An unannotated video plays from the beginning through the end.
  var CUES = {};

  var sdkPromise;
  function sdk() {
    if (window.YT && typeof window.YT.Player === 'function') return Promise.resolve(window.YT);
    if (sdkPromise) return sdkPromise;
    sdkPromise = new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      var finish = function (err) {
        clearInterval(poll);
        clearTimeout(limit);
        if (err) { script.remove(); reject(err); }
        else resolve(window.YT);
      };
      var poll = setInterval(function () {
        if (window.YT && typeof window.YT.Player === 'function') finish();
      }, 50);
      var limit = setTimeout(function () { finish(new Error('YouTube timed out')); }, 12000);
      script.onerror = function () { finish(new Error('YouTube did not load')); };
      script.src = 'https://www.youtube.com/iframe_api';
      document.head.appendChild(script);
    }).catch(function (err) { sdkPromise = null; throw err; });
    return sdkPromise;
  }

  function bind(panel, startButton, songs, stopPreview) {
    var host = panel.querySelector('.hook-host');
    var status = panel.querySelector('.hook-status');
    var play = panel.querySelector('.hook-resume');
    var next = panel.querySelector('.hook-next');
    var close = panel.querySelector('.hook-stop');
    var link = panel.querySelector('.hook-link');
    var player = null, ready = false, active = false, generation = 0;
    var queue = [], index = -1, readyTimer, advanceTimer, started = false;

    function message(value) { status.textContent = value; }
    function trackLabel() {
      var song = queue[index];
      return song ? song.title + (song.artist ? ' · ' + song.artist : '') : '';
    }
    function stop() {
      var wasActive = active;
      generation++;
      active = false;
      ready = false;
      clearTimeout(readyTimer);
      clearTimeout(advanceTimer);
      if (player) player.destroy();
      player = null;
      host.replaceChildren();
      panel.hidden = true;
      link.hidden = true;
      play.disabled = next.disabled = true;
      return wasActive;
    }
    function openLink() {
      var song = queue[index];
      link.href = 'https://www.youtube.com/watch?v=' + song.id + (song.start ? '&t=' + Math.floor(song.start) + 's' : '');
      link.hidden = false;
    }
    function move(i, autoplay) {
      clearTimeout(advanceTimer);
      index = i;
      started = false;
      if (index >= queue.length) {
        player.stopVideo();
        message('Set finished. Select YouTube set to replay.');
        link.hidden = true;
        play.disabled = next.disabled = true;
        return;
      }
      var song = queue[index];
      var cue = { videoId: song.id, startSeconds: song.start };
      if (song.end !== undefined) cue.endSeconds = song.end;
      play.disabled = next.disabled = false;
      openLink();
      message((autoplay ? 'Loading: ' : 'Ready: ') + trackLabel());
      if (autoplay) player.loadVideoById(cue);
      else player.cueVideoById(cue);
    }
    startButton.addEventListener('click', function () {
      stop();
      stopPreview();
      active = true;
      panel.hidden = false;
      close.focus();
      queue = makeQueue(songs(), CUES);
      index = -1;
      if (!queue.length) { message('None of these tracks has a YouTube match.'); return; }
      index = 0;
      openLink();
      message('Loading YouTube…');
      var token = generation;
      sdk().then(function (YT) {
        if (token !== generation) return;
        var mount = document.createElement('div');
        host.appendChild(mount);
        readyTimer = setTimeout(function () {
          if (token === generation && !ready) message('Player not responding. Use the YouTube link or reopen the set.');
        }, 12000);
        player = new YT.Player(mount, {
          width: '100%', height: '100%',
          playerVars: { playsinline: 1, origin: location.origin },
          events: {
            onReady: function () {
              if (token !== generation) return;
              clearTimeout(readyTimer);
              ready = true;
              move(0, false);
            },
            onStateChange: function (e) {
              if (token !== generation || !ready || index >= queue.length) return;
              if (e.data === YT.PlayerState.PLAYING) {
                started = true;
                message('Playing ' + (index + 1) + '/' + queue.length + ': ' + trackLabel());
              } else if (e.data === YT.PlayerState.ENDED && started) {
                started = false;
                advanceTimer = setTimeout(function () {
                  if (token === generation) move(index + 1, true);
                }, 0);
              }
            },
            onAutoplayBlocked: function () {
              if (token === generation) message('Tap Play video to continue: ' + trackLabel());
            },
            onError: function () {
              if (token === generation) {
                clearTimeout(advanceTimer);
                message('This video is unavailable here. Use Next or Watch on YouTube.');
                play.disabled = true;
              }
            }
          }
        });
        player.getIframe().setAttribute('title', 'Offchart YouTube set player');
      }).catch(function () {
        if (token === generation) message('YouTube did not load. Use the link or reopen the set to retry.');
      });
    });
    play.addEventListener('click', function () { if (ready && index < queue.length) player.playVideo(); });
    next.addEventListener('click', function () { if (ready && index < queue.length) move(index + 1, true); });
    close.addEventListener('click', function () { stop(); startButton.focus(); });
    return stop;
  }
  window.offchartHookPlayer = { bind: bind };
})();
