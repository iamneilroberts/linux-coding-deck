// Reads the state files hooks/deck-hook.mjs and bin/deck-report write (one per terminal).
// Shared by the tmux and terminal backends.
const fs = require('node:fs');
const path = require('node:path');
const { HOOK_STATE_DIR } = require('../paths');
const { contextTokens } = require('../context');

const DAY = 86400 * 1000;

function alive(pid) {
  if (!pid) return true; // nothing to check against
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function readFile(key, dir = HOOK_STATE_DIR) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, `${key}.json`), 'utf8')); } catch { return null; }
}

// A state file as a Session for store.js. The file key is also the backend's target id.
function toSession(j) {
  return {
    key: j.key, hostSessionId: j.key, cliSessionId: j.cliSessionId || '', state: j.state, detail: j.detail || '',
    at: j.at, cwd: j.cwd || '', firstPrompt: j.firstPrompt || '', agent: j.agent || '',
    transcript: j.transcript || '', ctx: contextTokens(j.transcript, j.agent || 'claude'),
    locator: j.locator || {}, focused: false,
  };
}

// Live sessions. Drops agents whose process is gone (deleting their files after a day) and
// sessions that ended more than a minute ago.
function read(dir = HOOK_STATE_DIR) {
  const now = Date.now();
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const n of names) {
    if (!n.endsWith('.json')) continue;
    const j = readFile(n.slice(0, -5), dir);
    if (!j || !j.key) continue;
    if (!alive(j.pid)) {
      if (now - j.at > DAY) try { fs.unlinkSync(path.join(dir, n)); } catch {}
      continue;
    }
    if (j.state === 'ended' && now - j.at > 60000) continue;
    out.push(toSession(j));
  }
  return out;
}

// What backend.agent() reports for a hook-tracked session.
const STATUS = { working: 'working', input: 'blocked', stopped: 'done' };
function agent(key) {
  const j = readFile(key);
  if (!j) throw new Error(`no state for ${key}`);
  return { status: STATUS[j.state] || 'idle', sid: j.cliSessionId || '' };
}

module.exports = { read, agent, readFile };
