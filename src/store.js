// Builds the deck's session list from a backend snapshot { now, host, records, hooks }
// (see backends/index.js): slots, pages, hidden sessions, projects, who needs you.
const fs = require('node:fs');
const path = require('node:path');
const { loadConfig, SLOTS_FILE } = require('./paths');

const DAY = 86400 * 1000;

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

// The repo a session belongs to. Worktrees count as their main repo.
function projectRoot(cwd) {
  return String(cwd || '').replace(/\/\.(claude\/)?worktrees\/.*$/i, '').replace(/\/+$/, '');
}

const base = p => String(p || '').split('/').filter(Boolean).pop() || '';
// Projects are grouped by folder name, so one repo cloned in two places is one project.
const sameProject = (root, name) => base(root).toLowerCase() === String(name || '').toLowerCase();

// Decide the shown state of one session. `now` is the snapshot's clock.
function resolve(hook, now) {
  let state = hook.state;
  // Working with no hook event for 10 minutes is stale (interrupted, crashed). A live
  // source (herdr) reports its current state, so it is never stale.
  if (state === 'working' && !hook.live && now - hook.at > 10 * 60 * 1000) state = 'idle';
  if (state === 'stopped') state = 'done';
  if (!['working', 'input', 'error', 'done'].includes(state)) state = 'idle';
  return { state, since: hook.at || now, detail: hook.detail || '' };
}

class Store {
  // fetch: () => a snapshot, or a Promise of one (backend.snapshot).
  constructor(log, fetch, file = SLOTS_FILE) {
    this.log = log;
    this.fetch = fetch;
    this.file = file;
    this.cfg = loadConfig();
    this.slots = new Array(this.cfg.slotCount).fill(null); // slot -> session key
    this.hidden = {}; // key -> lastActivity at hide time
    this.project = null; // project name (folder name), or null for all projects
    const saved = readJson(this.file);
    if (saved && Array.isArray(saved.slots)) {
      saved.slots.slice(0, this.cfg.slotCount).forEach((k, i) => { this.slots[i] = k || null; });
      this.hidden = saved.hidden || {};
      this.project = saved.project || null;
    }
    this.all = new Map();      // every visible session, all projects
    this.sessions = new Map(); // visible sessions in the chosen project
    this.projects = [];        // [{ root, name, lastActivity }] most recent first; root = newest folder
    this.overflow = 0;
    this.online = true;
    this.clockSkew = 0;
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify({ slots: this.slots, hidden: this.hidden, project: this.project }));
    } catch (e) { this.log(`save slots failed: ${e.message}`); }
  }

  async refresh() {
    this.cfg = loadConfig();
    let snap;
    try {
      snap = await this.fetch();
      this.online = true;
    } catch (e) {
      if (this.online) this.log(`snapshot failed: ${e.message}`);
      this.online = false;
      return;
    }
    this.apply(snap);
  }

  apply(snap) {
    const now = snap.now;
    this.clockSkew = Date.now() - now; // snapshot clock vs ours, for "5m ago" labels
    const since = now - this.cfg.windowHours * 3600 * 1000;
    const hooks = new Map(snap.hooks.map(h => [h.key, h]));
    const all = new Map();

    // Projects for the Project key: most recently active first.
    const proj = new Map();
    for (const h of hooks.values()) {
      const root = projectRoot(h.cwd);
      if (!root) continue;
      const k = base(root).toLowerCase();
      const p = proj.get(k);
      if (!p || h.at > p.lastActivity) proj.set(k, { root, name: base(root), lastActivity: h.at });
    }
    this.projects = [...proj.values()].sort((a, b) => b.lastActivity - a.lastActivity).slice(0, this.cfg.projectCount);

    for (const [key, h] of hooks) {
      if (h.state === 'ended' || h.at < since) continue;
      const root = projectRoot(h.cwd);
      all.set(key, {
        key, hostId: h.hostSessionId || '', title: h.firstPrompt || base(h.cwd) || 'Session',
        project: base(root), root, lastActivity: h.at, focused: !!h.focused,
        ctx: h.ctx || 0, transcript: h.transcript || '', sid: h.cliSessionId || '', cwd: h.cwd || '', ...resolve(h, now),
      });
    }
    // Hidden sessions come back when they do something new.
    for (const [key, at] of Object.entries(this.hidden)) {
      const s = all.get(key);
      if (!s) { if (now - at > 7 * DAY) delete this.hidden[key]; continue; }
      if (s.lastActivity > at + 2000) delete this.hidden[key];
      else all.delete(key);
    }
    this.all = all;
    const sessions = new Map([...all].filter(([, s]) => !this.project || sameProject(s.root, this.project)));
    this.sessions = sessions;

    // Slots keep their order. When a session leaves, the ones after it move up, so there are
    // no gaps; new sessions go on the end.
    const kept = this.slots.filter(k => k && sessions.has(k));
    while (kept.length < this.slots.length) kept.push(null);
    let changed = kept.some((k, i) => k !== this.slots[i]);
    this.slots = kept;
    const placed = new Set(this.slots.filter(Boolean));
    const waiting = [...sessions.values()].filter(s => !placed.has(s.key)).sort((a, b) => b.lastActivity - a.lastActivity);
    for (const s of waiting) {
      const free = this.slots.indexOf(null);
      if (free === -1) break;
      this.slots[free] = s.key; placed.add(s.key); changed = true;
    }
    // Full: a session that needs you replaces the oldest quiet one.
    for (const s of waiting) {
      if (placed.has(s.key) || !(s.state === 'input' || s.state === 'error' || s.state === 'working')) continue;
      let victim = -1; let oldest = Infinity;
      this.slots.forEach((k, i) => {
        const o = sessions.get(k);
        if (o && (o.state === 'idle' || o.state === 'done') && o.lastActivity < oldest) { oldest = o.lastActivity; victim = i; }
      });
      if (victim === -1) break;
      placed.delete(this.slots[victim]);
      this.slots[victim] = s.key; placed.add(s.key); changed = true;
    }
    this.overflow = [...sessions.keys()].filter(k => !placed.has(k)).length;
    if (changed) this.save();
  }

  slot(i) {
    const k = this.slots[i];
    if (!k) return null;
    const s = this.sessions.get(k);
    return s ? { ...s, since: s.since + this.clockSkew, index: i } : null;
  }

  hide(key) {
    const s = this.all.get(key);
    if (!s) return;
    this.hidden[key] = s.lastActivity;
    const i = this.slots.indexOf(key);
    if (i !== -1) { this.slots.splice(i, 1); this.slots.push(null); }
    this.save();
  }

  // Project key: all -> most recent project -> ... -> all.
  cycleProject() {
    const list = this.projects.map(p => p.name);
    const i = this.project ? list.findIndex(n => n.toLowerCase() === this.project.toLowerCase()) : -1;
    this.project = i + 1 < list.length ? list[i + 1] : null;
    this.slots.fill(null);
    this.save();
  }

  clearProject() {
    this.project = null;
    this.slots.fill(null);
    this.save();
  }

  projectName() {
    return this.project || '';
  }

  // Folder for a new session in the chosen project (its most recently used location).
  projectFolder() {
    if (!this.project) return '';
    const p = this.projects.find(x => x.name.toLowerCase() === this.project.toLowerCase());
    return p ? p.root : '';
  }

  // Sessions waiting on you, longest wait first. inProject=false: everywhere else.
  needsMe(inProject = true) {
    const src = inProject ? this.sessions : new Map([...this.all].filter(([k]) => !this.sessions.has(k)));
    return [...src.values()].filter(s => s.state === 'input' || s.state === 'error').sort((a, b) => a.since - b.since);
  }
}

module.exports = { Store };
