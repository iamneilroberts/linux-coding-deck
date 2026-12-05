# Extending

Four common changes: report another agent to the deck, integrate VS Code, add a backend, add a key action. Verification status is marked where it matters. "Verified" means checked against documentation or a real program, "unverified" means not.

## 1. Another agent CLI

The deck sees an agent only through a state file written by `hooks/deck-hook.mjs` or `bin/deck-report`. One file per terminal, in `~/.local/state/coding-deck/state/` (`$CODING_DECK_DIR/state/` if set). The tmux and terminal backends read them. herdr users need none of this.

### The hook, with `--agent`

`hooks/deck-hook.mjs` reads Claude Code's hook JSON on stdin (`session_id`, `hook_event_name`, `transcript_path`, `cwd`, and so on) and writes a state. `--agent <name>` labels who wrote it (default `claude`). Any agent that sends the same JSON shape works with `node hooks/deck-hook.mjs --agent <name>`.

| Event | Slot state |
|---|---|
| SessionStart | idle |
| UserPromptSubmit | working |
| PreToolUse | needs you, only for `AskUserQuestion` and `ExitPlanMode` |
| PostToolUse, PostToolUseFailure, PermissionDenied | working |
| PermissionRequest | needs you (`Allow <tool>?`) |
| Notification | needs you for `permission_prompt` and `elicitation_dialog`; other types ignored |
| Stop | done |
| StopFailure | error |
| SessionEnd | ended (slot disappears after 60 s) |

Events an agent does not have are never sent, which is fine. The context meter only understands the transcript formats of `claude` and `codex`; any other `--agent` value gets no meter.

Sessions are only recorded when `CLAUDE_CODE_ENTRYPOINT` is unset, `cli`, `claude-desktop` or `claude-vscode`. Other values (SDK, headless) are skipped. That variable is undocumented by Anthropic; the `claude-vscode` value comes from a public issue report.

### Codex CLI: hooks (JSON shape verified, deck behaviour with Codex unverified)

Codex has lifecycle hooks in `$CODEX_HOME/hooks.json` (default `~/.codex/hooks.json`). The structure below matches Codex's documentation and a local file. Codex asks you to trust new hooks with `/hooks`. Codex has no Notification or PostToolUseFailure event.

```json
{
  "hooks": {
    "SessionStart":     [{ "hooks": [{ "type": "command", "command": "node /path/to/linux-coding-deck/hooks/deck-hook.mjs --agent codex", "timeout": 10 }] }],
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "node /path/to/linux-coding-deck/hooks/deck-hook.mjs --agent codex", "timeout": 10 }] }],
    "PreToolUse":       [{ "hooks": [{ "type": "command", "command": "node /path/to/linux-coding-deck/hooks/deck-hook.mjs --agent codex", "timeout": 10 }] }],
    "PermissionRequest":[{ "hooks": [{ "type": "command", "command": "node /path/to/linux-coding-deck/hooks/deck-hook.mjs --agent codex", "timeout": 10 }] }],
    "PostToolUse":      [{ "hooks": [{ "type": "command", "command": "node /path/to/linux-coding-deck/hooks/deck-hook.mjs --agent codex", "timeout": 10 }] }],
    "Stop":             [{ "hooks": [{ "type": "command", "command": "node /path/to/linux-coding-deck/hooks/deck-hook.mjs --agent codex", "timeout": 10 }] }],
    "SessionEnd":       [{ "hooks": [{ "type": "command", "command": "node /path/to/linux-coding-deck/hooks/deck-hook.mjs --agent codex", "timeout": 10 }] }]
  }
}
```

Not verified: that these events produce correct slot states in a live Codex session with the deck running. Codex's `Interrupt` event is not mapped, so after an interrupt a Codex slot shows working until its next event or the 10-minute stale rule. The Codex context meter reads `last_token_usage.input_tokens` from `token_count` events in the rollout file. That is inferred from one local sample and is not documented.

### Codex CLI: legacy `notify` (documented; deck behaviour unverified)

Codex's older `notify` setting runs a program once, at `agent-turn-complete`, and appends one JSON argument. `bin/deck-report` ignores extra arguments, so this works:

```toml
notify = ["/path/to/linux-coding-deck/bin/deck-report", "done"]
```

It only reports "done". The slot never shows working or needs-you this way, and there is no context meter. Prefer the hooks above.

### Anything else: `bin/deck-report`

```
bin/deck-report <working|input|done|idle|error|ended> [--detail text] [--title text]
```

The terminal it runs in decides the slot (same rules as the hook: tmux pane, kitty window, WezTerm pane, pty, else the process id). Agent name is `other`, so no context meter. `--title` sets the slot title. Example, a wrapper that marks a session around a command:

```
bin/deck-report working --title "my agent"; my-agent; bin/deck-report ended
```

From reading the code (untested): the reporting process is the first non-shell ancestor of `deck-report`. Inside tmux, kitty or WezTerm the slot key comes from environment variables and is stable. In a plain terminal, called from a shell wrapper, that ancestor may be the terminal program itself, so several tabs could share one slot. Calling it from the agent's own process, as `notify` does, avoids this.

## 2. VS Code

### What may work today

Unverified: the Claude Code extension's panel bundles its own CLI and reads hooks from the same settings. If hooks fire there (the docs imply it, no one has tested it with the deck), the hook records sessions with the entrypoint `claude-vscode`, which the deck tracks. Such a session has no tmux, kitty or WezTerm variables, so it is a `typed` session: its slot shows state, and tapping it runs `code <cwd>` (when the hook saw `TERM_PROGRAM=vscode`) to bring the window forward. Keys such as Approve go to whatever window has OS focus through the typer, so they work only if VS Code is focused, the typer works on your desktop, and the panel has keyboard focus. Handoff refuses typed sessions.

`claude` typed in VS Code's integrated terminal is the normal CLI. Run it inside tmux there if you want targeted keys.

### Sketch: a minimal extension (not shipped, not tested)

The gap is that nothing from outside VS Code can send text to an integrated terminal. A small extension could expose that. This is a sketch from memory of the VS Code API; treat names and behaviour as unverified.

```js
// extension.js (sketch only)
const vscode = require('vscode');

exports.activate = ctx => {
  ctx.subscriptions.push(vscode.window.registerUriHandler({
    // xdg-open 'vscode://<publisher>.<name>/send?pid=1234&text=%2Fcompact&enter=1'
    async handleUri(uri) {
      const q = new URLSearchParams(uri.query);
      for (const t of vscode.window.terminals) {
        if (String(await t.processId) !== q.get('pid')) continue;
        t.show();                                         // focus the terminal
        if (q.get('text')) t.sendText(q.get('text'), q.get('enter') === '1'); // true appends Enter
        return;
      }
    },
  }));
};
```

To use it, the deck would need a new driver in `src/backends/terminal.js` (see section 3) that records the terminal's pid in the state file and calls `xdg-open` with that URI. The hook would also need to record which process owns the terminal. None of that exists. A URI handler is a one-way channel, so `read` and `agent()` status stay hook-only.

Separately, `vscode://anthropic.claude-code/open?prompt=<urlencoded>&session=<id>` opened with `xdg-open` opens or focuses a Claude tab and pre-fills the prompt without submitting it (from the extension's docs; not used by the deck).

## 3. A new backend

Backend files live in `src/backends/`. The interface is in [BACKENDS.md](BACKENDS.md) and at the top of `src/backends/index.js`.

Checklist:

1. Create `src/backends/<name>.js` exporting `create({ cfg, exec = defaultExec, log })` that returns every member of the interface: `name`, `available`, `snapshot`, `current`, `focus`, `keys`, `prompt`, `agent`, `read`, `newSession`, `can`. Reuse `defaultExec` from `./tmux`.
2. `snapshot()` returns `{ now: Date.now(), host: '<name>', records: [], hooks: [...] }`. Each session needs `key`, `hostSessionId`, `cliSessionId`, `state` (`working`, `input`, `stopped`, `idle`, `error`), `at`, `cwd`, `firstPrompt`, `ctx`, `transcript`. If your source is live, set `live: true`. Hook-based backends can call `hookstate.read()` from `./hookstate`.
3. Make `keys()` and `prompt()` accept a `null` target and mean "the session the user is looking at". Throw on unsupported operations; `main.js` flashes the key red on any rejection.
4. `can(target, what)` must be honest. Handoff only starts when `can(target, 'target')` is true.
5. Register it in `BACKENDS` in `src/backends/index.js`. Add it to the `auto` order there only if `available()` is cheap and reliable. The error message for an unknown name lists the valid ones; update it.
6. Add a row to the matrix in [BACKENDS.md](BACKENDS.md) and the README.

Testing: `exec` is injectable, so record command lines instead of running them.

```js
const calls = [];
const b = require('../src/backends/mine').create({
  cfg: {},
  exec: async (cmd, args) => { calls.push([cmd, ...args]); return ''; },
});
await b.keys('target-1', 'enter');
assert.deepEqual(calls, [['mytool', 'send', 'target-1', 'Enter']]);
```

`npm test` runs `node --test`, which picks up `*.test.js` files and files under `test/`.

## 4. A new key action

1. `src/keymap.js`: put the action name in `GRID` (or `ROUND` or `STRIP`). Every key press reaches `onPress` with how long it was held (a hold is longer than `HOLD_MS`). Update the comment table at the top.
2. `src/main.js`, `onPress`: add a `case`. Helpers: `keys('enter', ...)` sends named keys to the current session, `type('text')` types a prompt and Enter, `act(label, fn)` runs any backend call and flashes the key green or red. Use `long` for the held variant.
3. `src/main.js`, `faceFor`: add a `case` returning an SVG string. `R.commandFace(iconName, label, { accent, badge, dim })` makes the standard light key.
4. `src/render.js`: if you need a new icon, add a 24x24 stroke path to `ICONS`. Faces are drawn in a 144-unit square and scaled to the pad's key size.
5. If the action needs a new key name (for example `ctrl+d`), add it everywhere key names are mapped: `KEYS` in `src/backends/tmux.js`, `BYTES` and every entry of `TYPERS` in `src/backends/terminal.js`. herdr passes names through unchanged; check herdr accepts it.
6. `tools/faces.js` has its own copy of `faceFor` for the HTML preview and `tools/demo-image.js` for the picture; update them if you want the new key to appear.
