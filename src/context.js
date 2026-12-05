// How full each session's context is, read from the tail of its transcript.
// Unknown formats and missing files give 0 (no meter). Nothing here throws.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PROJECTS = path.join(os.homedir(), '.claude', 'projects');
const paths = new Map();  // session id -> transcript path, or { miss: time }
const sizes = new Map();  // transcript path -> { size, ctx }

// Claude Code keeps ~/.claude/projects/<cwd with / and . as ->/<session id>.jsonl.
function transcriptPath(sid, cwd) {
  const hit = paths.get(sid);
  if (typeof hit === 'string') return hit;
  if (hit && Date.now() - hit.miss < 30000) return null; // brand-new session: file not written yet
  let p = path.join(PROJECTS, String(cwd).replace(/[/.]/g, '-'), `${sid}.jsonl`);
  if (!fs.existsSync(p)) {
    // The session may have started in another folder than the pane's current one.
    p = null;
    try {
      for (const d of fs.readdirSync(PROJECTS)) {
        const q = path.join(PROJECTS, d, `${sid}.jsonl`);
        if (fs.existsSync(q)) { p = q; break; }
      }
    } catch {}
  }
  paths.set(sid, p || { miss: Date.now() });
  return p;
}

// Claude: what the latest main-thread API call sent (input + cache read + cache write).
function claudeTokens(line) {
  if (!line.includes('"usage"')) return null;
  const j = JSON.parse(line);
  const u = j.type === 'assistant' && !j.isSidechain && j.message && j.message.usage;
  return u ? (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0) : null;
}

// Codex rollout (~/.codex/sessions/.../rollout-*.jsonl): token_count events. Taking
// last_token_usage.input_tokens as the context size is an inference from one local sample,
// not documented; any other shape gives null.
function codexTokens(line) {
  if (!line.includes('"token_count"')) return null;
  const j = JSON.parse(line);
  const u = j.type === 'event_msg' && j.payload && j.payload.type === 'token_count' && j.payload.info && j.payload.info.last_token_usage;
  return u && typeof u.input_tokens === 'number' ? u.input_tokens : null;
}

// Only the transcript's tail is read, and only when the file has grown.
function contextTokens(p, agent = 'claude') {
  const parse = agent === 'codex' ? codexTokens : agent === 'claude' ? claudeTokens : null;
  if (!p || !parse) return 0;
  try {
    const size = fs.statSync(p).size;
    const prev = sizes.get(p);
    if (prev && prev.size === size) return prev.ctx;
    const len = Math.min(size, 512 * 1024);
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(p, 'r');
    try { fs.readSync(fd, buf, 0, len, size - len); } finally { fs.closeSync(fd); }
    let ctx = prev ? prev.ctx : 0;
    const lines = buf.toString('utf8').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      let n = null;
      try { n = parse(lines[i]); } catch {} // the first line of the tail is usually cut in half
      if (n !== null) { ctx = n; break; }
    }
    sizes.set(p, { size, ctx });
    return ctx;
  } catch { return 0; }
}

module.exports = { transcriptPath, contextTokens };
