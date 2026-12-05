// The one writer of deck state files, shared by hooks/deck-hook.mjs and bin/deck-report.
// One file per terminal (not per session), so a terminal keeps its slot across /clear.
// No dependencies beyond src/paths.js. Callers swallow every error.
import fs from 'node:fs';
import path from 'node:path';
import paths from '../../src/paths.js';

const SHELLS = new Set(['sh', 'bash', 'dash', 'zsh', 'fish', 'ksh', 'mksh', 'tcsh', 'csh', 'busybox']);

// /proc/<pid>/stat: "pid (comm) state ppid pgrp session tty_nr ...". comm may hold spaces.
function stat(pid) {
  const s = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
  const close = s.lastIndexOf(')');
  const rest = s.slice(close + 2).split(' ');
  return { comm: s.slice(s.indexOf('(') + 1, close), ppid: Number(rest[1]), tty: Number(rest[4]) };
}

// The agent is the first ancestor that is not a shell (hooks usually run under `sh -c`).
function agentPid() {
  let pid = process.ppid;
  try {
    for (let i = 0; i < 8 && pid > 1; i++) {
      const s = stat(pid);
      if (!SHELLS.has(s.comm)) return pid;
      pid = s.ppid;
    }
  } catch {}
  return process.ppid;
}

// tty_nr -> "pts-N" (Unix98 ptys are majors 136-143).
function ttyOf(pid) {
  try {
    const dev = stat(pid).tty;
    const major = (dev >> 8) & 0xfff;
    const minor = (dev & 0xff) | ((dev >> 12) & 0xfff00);
    return major >= 136 && major <= 143 ? `pts-${(major - 136) * 256 + minor}` : '';
  } catch { return ''; }
}

export function locator(env, pid) {
  return {
    tmux: env.TMUX || '', tmuxPane: env.TMUX_PANE || '',
    kittyWindow: env.KITTY_WINDOW_ID || '', kittyListenOn: env.KITTY_LISTEN_ON || '',
    weztermPane: env.WEZTERM_PANE || '', weztermSocket: env.WEZTERM_UNIX_SOCKET || '',
    termProgram: env.TERM_PROGRAM || '', windowId: env.WINDOWID || '',
    herdrPane: env.HERDR_PANE_ID || '', tty: ttyOf(pid),
  };
}

const safe = s => String(s).replace(/[^\w.%-]/g, '_');

export function keyFor(loc, sessionId, pid) {
  if (loc.tmuxPane) return `tmux_${safe(path.basename(loc.tmux.split(',')[0]) || 'default')}_${safe(loc.tmuxPane)}`;
  // kitty window ids restart at 1 in every kitty instance; the socket tells instances apart.
  if (loc.kittyWindow && loc.kittyListenOn) return `kitty_${safe(path.basename(loc.kittyListenOn))}_${safe(loc.kittyWindow)}`;
  if (loc.weztermPane) return `wezterm_${safe(loc.weztermPane)}`;
  if (loc.tty) return `tty_${loc.tty}`;
  return `sid_${safe(sessionId || `pid${pid}`)}`;
}

// s: { agent, sessionId, state, detail, event, prompt, title, transcript, cwd }
export function write(s) {
  const pid = agentPid();
  const loc = locator(process.env, pid);
  const key = keyFor(loc, s.sessionId, pid);
  const file = path.join(paths.HOOK_STATE_DIR, `${key}.json`);
  const now = Date.now();
  let prev = {};
  try { prev = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  // Async hooks can finish out of order: keep the newest event, and never let the old
  // session's SessionEnd overwrite the new one's SessionStart after a /clear.
  if (prev.at > now) return;
  const sid = s.sessionId || '';
  const same = (prev.cliSessionId || '') === sid;
  if (s.state === 'ended' && !same && prev.cliSessionId) return;
  const prompt = s.prompt ?? (same ? prev.prompt || '' : '');
  const out = {
    key, agent: s.agent, cliSessionId: sid, cwd: s.cwd || prev.cwd || '',
    state: s.state, detail: s.detail || '', event: s.event || '',
    prompt, firstPrompt: s.title || (same && prev.firstPrompt) || (s.prompt || ''),
    transcript: s.transcript || (same ? prev.transcript || '' : ''),
    pid, locator: loc, at: now,
  };
  fs.mkdirSync(paths.HOOK_STATE_DIR, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(out));
  fs.renameSync(tmp, file);
}
