// The Handoff key: in one session, run /handoff, find and verify the file it wrote,
// /clear, then /pickup <that exact file>. Claude cannot /clear itself, so the deck drives it.
// The three commands and the file pattern come from config (handoffCmd, clearCmd,
// pickupCmd, handoffGlob, handoffDirs); the defaults are the ones named here.
//
// Safety rules:
//  - Only on sessions the backend can address directly (can(target, 'target')): never by
//    typing into whatever window has focus.
//  - Only starts on a session that is idle or done (never mid-turn).
//  - Never sends /clear without exactly ONE new handoff file proven to come from this session
//    (named in the pane's own output, or carrying this session's transcript path / id).
//  - Confirms /clear by Claude's session id changing before sending /pickup.
//  - State lives in memory only: if the deck restarts mid-run, nothing more is sent.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const runs = new Map(); // target id -> { step, title, file, error, finished, at }
const timing = { scale: 1 }; // tests shrink every wait
const sleep = ms => new Promise(r => setTimeout(r, ms * timing.scale));
const home = p => String(p).replace(/^~(?=$|\/)/, os.homedir());

// Where /handoff may have written: the shared coordination dir (when its resolver script
// exists), configured extra dirs, else in-tree docs/summaries.
function handoffDirs(cwd, cfg) {
  const dirs = [];
  const sh = (cmd, args) => { try { return execFileSync(cmd, args, { cwd, timeout: 5000 }).toString().trim(); } catch { return ''; } };
  const resolver = path.join(os.homedir(), '.claude', 'coordination', 'resolve-coord-dir.sh');
  const coord = fs.existsSync(resolver) ? sh('bash', [resolver]) : '';
  if (coord) dirs.push(path.join(coord, 'handoffs'));
  for (const d of cfg.handoffDirs || []) dirs.push(home(d));
  const top = sh('git', ['rev-parse', '--show-toplevel']);
  if (top) dirs.push(path.join(top, 'docs', 'summaries'));
  dirs.push(path.join(cwd, 'docs', 'summaries'));
  return [...new Set(dirs)];
}

// A file-name glob (* and ?) as a RegExp.
const globRe = g => new RegExp(`^${String(g).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);

function newHandoffs(dirs, since, glob) {
  const re = globRe(glob);
  const out = [];
  for (const d of dirs) {
    let names = [];
    try { names = fs.readdirSync(d); } catch { continue; }
    for (const n of names) {
      const p = path.join(d, n);
      try { if (re.test(n) && fs.statSync(p).mtimeMs > since) out.push(p); } catch {}
    }
  }
  return out;
}

// Wait for the agent to start working and then settle. A question (blocked) just waits longer.
async function waitTurn(backend, target, run, ms) {
  const end = Date.now() + ms;
  let started = false;
  while (Date.now() < end) {
    await sleep(1500);
    const { status } = await backend.agent(target);
    run.paused = status === 'blocked';
    if (status === 'working' || status === 'blocked') started = true;
    else if (started && (status === 'idle' || status === 'done')) return;
  }
  throw new Error(started ? 'the turn did not finish in time' : 'the agent never started the turn');
}

async function flow(s, backend, cfg, run, log) {
  const target = s.hostId;
  const before = await backend.agent(target);
  // /clear is confirmed by the session id changing, so without one nothing is sent.
  if (!before.sid) throw new Error(`no session id for this session, so ${cfg.clearCmd} could not be confirmed; nothing sent`);
  const t0 = Date.now() - 2000;

  log(`sending ${cfg.handoffCmd}`);
  await backend.prompt(target, cfg.handoffCmd);
  await waitTurn(backend, target, run, 20 * 60 * 1000);

  run.step = 'verify';
  const files = newHandoffs(handoffDirs(s.cwd, cfg), t0, cfg.handoffGlob);
  const screen = await backend.read(target, 300).catch(() => '');
  const mine = files.filter(f => {
    if (screen.includes(path.basename(f))) return true;
    try { const t = fs.readFileSync(f, 'utf8'); return (s.transcript && t.includes(s.transcript)) || (before.sid && t.includes(before.sid)); } catch { return false; }
  });
  if (mine.length !== 1) throw new Error(`need exactly 1 new handoff from this session, found ${mine.length} (${files.length} new in total); nothing cleared`);
  run.file = mine[0];
  log(`verified ${run.file}`);

  run.step = 'clear';
  const pickup = cfg.pickupCmd.replace(/\{file\}/g, run.file);
  await backend.prompt(target, cfg.clearCmd);
  for (let i = 0; i < 20; i++) {
    await sleep(1000);
    const now = await backend.agent(target);
    if (now.sid && now.sid !== before.sid && (now.status === 'idle' || now.status === 'done')) {
      run.step = 'pickup';
      log(`cleared; sending ${pickup}`);
      await backend.prompt(target, pickup);
      run.step = 'done';
      return;
    }
  }
  throw new Error(`${cfg.clearCmd} not confirmed (session id unchanged). Handoff is safe: ${pickup}`);
}

// Returns false (and does nothing) if the session cannot be handed off right now.
// cfg: the deck config (handoffCmd, clearCmd, pickupCmd, handoffGlob, handoffDirs).
function start(s, backend, cfg, log, onChange) {
  const target = s && s.hostId;
  if (!target) return false;
  if (!backend.can(target, 'target')) { log(`handoff ${target}: ${backend.name} cannot address this session directly`); return false; }
  const cur = runs.get(target);
  if (cur && !cur.finished) return false;
  if (!['idle', 'done'].includes(s.state)) { log(`handoff ${target}: session is ${s.state}, not idle`); return false; }
  const run = { step: 'handoff', title: s.title, at: Date.now() };
  runs.set(target, run);
  const say = m => log(`handoff ${target}: ${m}`);
  const tick = setInterval(onChange, 1000);
  flow(s, backend, cfg, run, say)
    .catch(e => { run.error = e.message.split('\n')[0]; say(`FAILED at ${run.step}: ${run.error}`); run.step = 'failed'; })
    .finally(() => { run.finished = true; run.at = Date.now(); clearInterval(tick); onChange(); });
  return true;
}

const active = () => [...runs.values()].find(r => !r.finished) || null;
const finished = () => [...runs.values()].filter(r => r.finished).sort((a, b) => b.at - a.at)[0] || null;
// A tap on the key acknowledges finished runs so their DONE/FAILED labels go away.
function dismiss() { for (const [k, r] of runs) if (r.finished) runs.delete(k); }

module.exports = { runs, start, active, finished, dismiss, timing };
