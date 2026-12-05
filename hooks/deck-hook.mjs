#!/usr/bin/env node
// Deck hook for Claude Code and Codex CLI (both pipe the same event JSON on stdin).
//   node /path/to/repo/hooks/deck-hook.mjs [--agent claude|codex]
// Writes one small state file per terminal for the deck to read (hooks/lib/state.mjs).
// It must never fail or slow the agent down, so every error is swallowed and it exits 0.
// Event names an agent does not have (Codex has no Notification) are simply never seen.

// Tools that stop and wait for the user.
const WAITING_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);

function stateFor(ev) {
  switch (ev.hook_event_name) {
    case 'SessionStart': return { state: 'idle' };
    case 'UserPromptSubmit': return { state: 'working' };
    case 'PreToolUse': return WAITING_TOOLS.has(ev.tool_name) ? { state: 'input', detail: ev.tool_name } : null;
    case 'PostToolUse':
    case 'PostToolUseFailure':
    case 'PermissionDenied': return { state: 'working' };
    // Fires the moment the approval prompt appears. Notification(permission_prompt) below
    // is only a late fallback: it waits ~6 s and in terminals only fires if you look away.
    case 'PermissionRequest': return { state: 'input', detail: `Allow ${ev.tool_name || 'tool'}?` };
    case 'Notification': {
      const t = ev.notification_type || '';
      const msg = String(ev.message || '');
      if (t === 'permission_prompt' || t === 'elicitation_dialog' || (!t && /permission/i.test(msg))) {
        return { state: 'input', detail: msg.slice(0, 120) };
      }
      return null; // idle_prompt and others: the turn already ended
    }
    case 'Stop': return { state: 'stopped' };
    case 'StopFailure': return { state: 'error', detail: String(ev.error || ev.message || 'API error').slice(0, 120) };
    case 'SessionEnd': return { state: 'ended', detail: ev.reason || '' };
    default: return null;
  }
}

// Interactive sessions only: CLI, desktop app and the VS Code extension (claude-vscode).
// SDK and headless runs set other values and are skipped. Codex does not set it ('').
const TRACKED = new Set(['', 'cli', 'claude-desktop', 'claude-vscode']);

try {
  const args = process.argv.slice(2);
  const a = args.indexOf('--agent');
  const agent = (a !== -1 && args[a + 1]) || 'claude';
  const fs = await import('node:fs');
  const raw = fs.readFileSync(0, 'utf8');
  const ev = raw ? JSON.parse(raw) : {};
  const next = TRACKED.has(process.env.CLAUDE_CODE_ENTRYPOINT || '') && ev.session_id ? stateFor(ev) : null;
  if (next) {
    const { write } = await import('./lib/state.mjs');
    const submit = ev.hook_event_name === 'UserPromptSubmit';
    write({
      agent, sessionId: ev.session_id, state: next.state, detail: next.detail, event: ev.hook_event_name,
      prompt: submit ? String(ev.prompt || '').slice(0, 200) : undefined,
      transcript: ev.transcript_path || '', cwd: ev.cwd || '',
    });
  }
} catch {}
process.exit(0);
