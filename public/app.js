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
})();
