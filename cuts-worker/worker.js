// The cut store: a Cloudflare Worker in front of D1.
//
// It does one job. Someone proposes a cut for a track, and that cut becomes the one
// offchart plays only after five distinct browsers agree on it. Nothing else is kept:
// no names, no accounts, no listening history. A voter is a random string the page
// made up for itself and keeps in its own browser.
//
// The site stays static. This is read at build time by build.py, which copies the
// accepted cuts into data/cuts.json, so a page never waits on this and never breaks
// when it is down.

const THRESHOLD = 5;

const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
  'access-control-allow-headers': 'content-type',
};

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...cors },
  });
}

function clean(v, lo, hi) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= lo && n <= hi ? n : null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    // everything the build needs, in one call
    if (path === '/cuts' && request.method === 'GET') {
      const { results } = await env.DB.prepare(
        'SELECT song_key, entry_sec, exit_sec, votes FROM cuts'
      ).all();
      const cuts = {};
      for (const r of results || []) {
        cuts[r.song_key] = { entry: r.entry_sec, exit: r.exit_sec, votes: r.votes };
      }
      return json({ cuts });
    }

    if (path === '/health') {
      try {
        await env.DB.prepare('SELECT 1').first();
        return json({ db: 'ok', threshold: THRESHOLD });
      } catch (e) {
        return json({ db: 'down' }, 503);
      }
    }

    // how many agree, for the queue the tune page is showing
    if (path === '/votes' && request.method === 'GET') {
      const keys = (url.searchParams.get('keys') || '').split(',').filter(Boolean).slice(0, 60);
      if (!keys.length) return json({ votes: {} });
      const marks = keys.map(() => '?').join(',');
      const { results } = await env.DB.prepare(
        `SELECT p.song_key, p.id, p.entry_sec, p.exit_sec, p.accepted,
                (SELECT COUNT(*) FROM votes v WHERE v.proposal_id = p.id) AS agree
           FROM proposals p
          WHERE p.song_key IN (${marks}) AND p.accepted = 0`
      ).bind(...keys).all();
      const out = {};
      for (const r of results || []) {
        out[r.song_key] = { agree: r.agree, entry: r.entry_sec, exit: r.exit_sec, proposal: r.id };
      }
      return json({ votes: out, threshold: THRESHOLD });
    }

    // propose a cut, and vote for it in the same step: proposing is agreeing
    if (path === '/propose' && request.method === 'POST') {
      let body;
      try { body = await request.json(); } catch { return json({ error: 'bad json' }, 400); }
      const key = String(body.key || '').slice(0, 200);
      const voter = String(body.voter || '').slice(0, 80);
      const entry = clean(body.entry, 0, 3600);
      const exit = clean(body.exit, 0, 3600);
      if (!key || !voter || entry === null || exit === null) return json({ error: 'missing fields' }, 400);
      if (exit - entry < 20) return json({ error: 'that window is too short to be a cut' }, 400);

      // an open proposal for this song within a few seconds is the same proposal;
      // a different one supersedes it, because the newest idea is the one being judged
      let row = await env.DB.prepare(
        `SELECT id, entry_sec, exit_sec FROM proposals
          WHERE song_key = ? AND accepted = 0 ORDER BY id DESC LIMIT 1`
      ).bind(key).first();
      if (!row || Math.abs(row.entry_sec - entry) > 2 || Math.abs(row.exit_sec - exit) > 2) {
        await env.DB.prepare('DELETE FROM proposals WHERE song_key = ? AND accepted = 0').bind(key).run();
        const ins = await env.DB.prepare(
          'INSERT INTO proposals (song_key, entry_sec, exit_sec) VALUES (?, ?, ?)'
        ).bind(key, entry, exit).run();
        row = { id: ins.meta.last_row_id, entry_sec: entry, exit_sec: exit };
      }

      await env.DB.prepare(
        'INSERT OR IGNORE INTO votes (proposal_id, voter) VALUES (?, ?)'
      ).bind(row.id, voter).run();

      const agree = (await env.DB.prepare(
        'SELECT COUNT(*) AS n FROM votes WHERE proposal_id = ?'
      ).bind(row.id).first())?.n || 0;

      let accepted = false;
      if (agree >= THRESHOLD) {
        await env.DB.prepare(
          'INSERT INTO cuts (song_key, entry_sec, exit_sec, votes) VALUES (?, ?, ?, ?) ' +
          'ON CONFLICT(song_key) DO UPDATE SET entry_sec = excluded.entry_sec, ' +
          'exit_sec = excluded.exit_sec, votes = excluded.votes, settled_at = datetime(\'now\')'
        ).bind(key, row.entry_sec, row.exit_sec, agree).run();
        await env.DB.prepare('UPDATE proposals SET accepted = 1 WHERE id = ?').bind(row.id).run();
        accepted = true;
      }
      return json({ agree, threshold: THRESHOLD, accepted });
    }

    return json({ error: 'not found' }, 404);
  },
};
