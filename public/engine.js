// Seed a song, an artist or a city; answer only from the published snapshot.
(function () {
  var data = null, songs = [], artists = [], places = [], last = [];

  function norm(s) {
    return (s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, ' ').trim();
  }
  function key(s) { return norm(s.artist) + '|' + norm(s.title); }

  function load() {
    return fetch('../data/latest.json', { cache: 'no-cache' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        data = d;
        var seen = {};
        d.places.forEach(function (p) {
          places.push({ name: p.name, slug: p.slug, only: p.only || [], songs: p.songs || [] });
          (p.songs || []).forEach(function (s) {
            var k = key(s);
            if (!seen[k]) { seen[k] = true; songs.push(Object.assign({}, s, { places: [p.name] })); }
            else {
              var e = songs.filter(function (x) { return key(x) === k; })[0];
              if (e && e.places.indexOf(p.name) < 0) e.places.push(p.name);
            }
          });
          (p.artists || []).forEach(function (a) {
            artists.push(Object.assign({}, a, { chartPlace: p.name }));
          });
        });
      });
  }

  function findPlace(q) {
    var n = norm(q);
    return places.filter(function (p) { return norm(p.name) === n; })[0] ||
           places.filter(function (p) { return n && norm(p.name).indexOf(n) === 0; })[0] || null;
  }
  function findArtist(q) {
    var n = norm(q);
    return artists.filter(function (a) { return norm(a.name) === n; })[0] ||
           artists.filter(function (a) { return n && norm(a.name).indexOf(n) === 0; })[0] || null;
  }
  function findSong(q) {
    var n = norm(q);
    if (!n) return null;
    return songs.filter(function (s) { return norm(s.title) === n; })[0] ||
      songs.filter(function (s) { return norm(s.title).indexOf(n) === 0; })[0] ||
      songs.filter(function (s) { return norm(s.artist + ' ' + s.title).indexOf(n) >= 0; })[0] || null;
  }

  function push(out, seen, s, reason) {
    var k = key(s) + '#' + reason;
    if (seen[k]) return;
    seen[k] = true;
    out.push({ song: s, reason: reason });
  }

  function fromSong(seed) {
    var out = [], seen = {};
    songs.forEach(function (s) {
      if (norm(s.artist) === norm(seed.artist) && key(s) !== key(seed))
        push(out, seen, s, 'also by ' + seed.artist);
    });
    if (seed.genre) {
      songs.forEach(function (s) {
        if (s.genre === seed.genre && norm(s.artist) !== norm(seed.artist))
          push(out, seen, s, 'same genre tag: ' + seed.genre);
      });
    }
    seed.places.forEach(function (pn) {
      var p = places.filter(function (x) { return x.name === pn; })[0];
      if (p) p.songs.slice(0, 12).forEach(function (s) {
        push(out, seen, s, 'also on the ' + pn + ' chart');
      });
    });
    if (seed.n_countries > 1) {
      songs.filter(function (s) { return (s.n_countries || 1) >= seed.n_countries; })
        .forEach(function (s) { push(out, seen, s, 'charts in as many countries (' + s.n_countries + ')'); });
    }
    return out;
  }

  function fromArtist(seed) {
    var out = [], seen = {};
    songs.forEach(function (s) {
      if (norm(s.artist) === norm(seed.name))
        push(out, seen, s, 'on the ' + s.places.join(' and ') + ' chart');
    });
    // A city artist has no MusicBrainz place on the card, but we know which city's
    // list they came from, and that is the same fact stated plainly.
    var place = seed.place || seed.chartPlace || '';
    if (place) {
      artists.forEach(function (a) {
        var ap = a.place || a.chartPlace || '';
        if (ap && norm(ap) === norm(place) && norm(a.name) !== norm(seed.name))
          out.push({ artist: a, reason: 'also listed from ' + place });
      });
      var p = places.filter(function (x) { return x.name === place; })[0];
      if (p) {
        p.songs.slice(0, 6).forEach(function (s) {
          push(out, seen, s, 'top of the ' + place + ' chart');
        });
      }
    }
    return out;
  }

  function fromPlace(seed) {
    var out = [], seen = {};
    (seed.only || []).forEach(function (s) {
      push(out, seen, s, 'charting in ' + seed.name + ' and nowhere else we read');
    });
    seed.songs.slice(0, 8).forEach(function (s) {
      push(out, seen, s, 'top of the ' + seed.name + ' chart');
    });
    return out;
  }

  // "female", "male" or "both", optionally "in <place>": the gender MusicBrainz
  // records for the credited artists. Never a guess from a name, never the listener.
  function fromGender(g, place) {
    var out = [], seen = {};
    (place ? place.songs : songs).forEach(function (s) {
      var sg = s.gender || '';
      if (g === 'both' ? sg.indexOf('+') >= 0 : sg === g)
        push(out, seen, s, 'MusicBrainz records the credited artists as ' + sg);
    });
    return out;
  }

  function render(seedLabel, results, empty) {
    var list = document.getElementById('eng-out');
    var status = document.getElementById('eng-status');
    last = [];
    list.innerHTML = '';
    var n = 0;
    results.forEach(function (r) {
      if (n >= 14) return;
      if (r.artist && !r.song) {
        var li = document.createElement('li');
        li.className = 'tr norank';
        li.innerHTML = '<span class="cov"></span><span class="tx"><span class="ti">' +
          esc(r.artist.name) + '</span><span class="ar">artist</span><span class="mt">' +
          esc(r.reason) + '</span></span><span class="lk">' +
          (r.artist.deezer ? '<a class="lnk" href="' + esc(r.artist.deezer) + '" target="_blank" rel="noopener">Deezer</a>' : '') +
          '<a class="lnk" href="https://open.spotify.com/search/' + encodeURIComponent(r.artist.name) +
          '" target="_blank" rel="noopener">Spotify</a></span>';
        list.appendChild(li);
        n++;
        return;
      }
      var s = r.song;
      last.push(s);
      var li2 = document.createElement('li');
      li2.className = 'tr norank';
      li2.innerHTML = '<span class="cov">' + (s.artwork ? '<img src="' + esc(s.artwork) + '" alt="" loading="lazy" width="52" height="52">' : '') +
        '</span><span class="tx"><span class="ti">' + esc(s.title) + '</span><span class="ar">' +
        esc(s.artist) + '</span><span class="mt">' + esc(r.reason) + '</span></span><span class="lk">' +
        (s.apple_url ? '<a class="lnk" href="' + esc(s.apple_url) + '" target="_blank" rel="noopener">Apple</a>' : '') +
        (s.spotify ? '<a class="lnk" href="' + esc(s.spotify) + '" target="_blank" rel="noopener">Spotify</a>' : '') +
        '</span>';
      list.appendChild(li2);
      n++;
    });
    status.textContent = results.length
      ? n + ' picks for "' + seedLabel + '", each with the reason it is here.'
      : empty || 'Nothing in this data matches "' + seedLabel + '" strongly enough to recommend. Try another spelling, or a city name.';
    document.getElementById('eng-actions').hidden = !last.length;
    if (last.length) {
      var m3u = ['#EXTM3U'].concat(last.map(function (s) {
        return '#EXTINF:-1,' + s.artist + ' - ' + s.title + '\n' + s.artist + ' - ' + s.title + '.mp3';
      })).join('\n');
      var blob = new Blob([m3u], { type: 'audio/x-mpegurl' });
      var a = document.getElementById('eng-m3u');
      a.href = URL.createObjectURL(blob);
      a.download = 'offchart-' + norm(seedLabel).replace(/ /g, '-') + '.m3u';
    }
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function run(raw) {
    if (!data) return;
    var v = (raw || '').trim();
    if (!v) return;
    var kind = '', val = v;
    var m = v.match(/^(place|song|artist):(.*)$/);
    if (m) { kind = m[1]; val = m[2]; }

    if (kind === 'place') {
      var p = places.filter(function (x) { return x.slug === val; })[0];
      if (p) return render(p.name, fromPlace(p));
    }
    if (kind === 'song') {
      var parts = val.split('|');
      var s = songs.filter(function (x) {
        return norm(x.artist) === norm(parts[0]) && norm(x.title) === norm(parts[1] || '');
      })[0];
      if (s) return render(s.title + ' — ' + s.artist, fromSong(s));
    }
    if (kind === 'artist') {
      var a = findArtist(val);
      if (a) return render(a.name, fromArtist(a));
    }
    var gm = norm(v).match(/^(male|female|both)(?: in (.+))?$/);
    var gp = gm && gm[2] ? findPlace(gm[2]) : null;
    if (gm && (!gm[2] || gp)) return render(v, fromGender(gm[1], gp),
      'No song on ' + (gp ? 'the ' + gp.name + ' chart' : 'these charts') + ' is credited to ' +
      (gm[1] === 'both' ? 'both male and female artists' : gm[1] + ' artists only') + ' right now.');
    var pl = findPlace(v);
    if (pl) return render(pl.name, fromPlace(pl));
    var ar = findArtist(v);
    if (ar) return render(ar.name, fromArtist(ar));
    var so = findSong(v);
    if (so) return render(so.title + ' — ' + so.artist, fromSong(so));
    render(v, []);
  }

  document.addEventListener('DOMContentLoaded', function () {
    load().then(function () {
      var form = document.getElementById('eng-form');
      if (!form) return;
      form.addEventListener('submit', function (e) {
        e.preventDefault();
        run(document.getElementById('eng-input').value);
      });
      document.getElementById('eng-copy').addEventListener('click', function () {
        var text = last.map(function (s) { return s.artist + ' - ' + s.title; }).join('\n');
        var btn = this;
        navigator.clipboard.writeText(text).then(function () {
          btn.textContent = 'Copied';
          setTimeout(function () { btn.textContent = 'Copy tracklist'; }, 1500);
        });
      });
      var q = new URLSearchParams(location.search).get('seed');
      if (q) { document.getElementById('eng-input').value = q; run(q); }
    });
  });
})();
