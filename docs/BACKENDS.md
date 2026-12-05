# Backends

A backend answers two questions: which agent sessions exist and what state are they in, and how do keys and prompts reach a session. Exactly one backend is active. Set it with `backend` in `~/.config/coding-deck/config.json`: `auto` (default), `herdr-app`, `herdr`, `tmux` or `terminal`.

`auto` picks herdr-app if `herdr-app ls` answers with a space, else herdr if `herdr agent list` answers, else tmux if a server runs on the default socket (`$TMUX_TMPDIR` or `/tmp`, `tmux-<uid>/default`), else terminal. The result is logged at startup (`backend: tmux (auto)`) and is read once; restart the deck to change it.

## Interface

Each file in `src/backends/` exports `create({ cfg, exec, log })` and returns this object. `exec(cmd, args, opts) -> Promise<stdout>` is injectable so tests can check command lines without running anything. The contract is documented at the top of `src/backends/index.js`.

| Member | Meaning |
|---|---|
| `name` | `'herdr-app'`, `'herdr'`, `'tmux'` or `'terminal'` |
| `available()` | Sync and cheap: can this backend run here right now? Used by `auto` |
| `snapshot()` | `{ now, host, records: [], hooks: [Session...] }` for `src/store.js` |
| `current()` | Target id of the session the user is looking at, or `null` |
| `focus(target)` | Bring that session to the front. Throws if unsupported |
| `keys(target, ...names)` | Names: `enter`, `esc`, `shift+tab`, `ctrl+u`, `ctrl+c`. `null` target means the current session |
| `prompt(target, text)` | Type the text, then Enter. `null` target means the current session |
| `agent(target)` | `{ status: 'idle'\|'working'\|'blocked'\|'done'\|'unknown', sid }`. Handoff polls this |
| `read(target, lines)` | Recent screen text, `''` if unsupported |
| `newSession(cwd)` | Start a new agent session. Throws if unsupported |
| `can(target, what)` | `what` is `'focus'`, `'target'`, `'read'` or `'new'`; true or false per session |

A Session record: `key` (stable per pane or terminal), `hostSessionId` (the target id), `cliSessionId`, `state` (`working`, `input`, `stopped`, `idle`, `error`, `ended`), `at` (time of the last change), `cwd`, `firstPrompt` (the title), `ctx` (context tokens), `transcript`, `focused`. Optional: `detail`, `agent`, `live` (set by herdr and herdr-app: their state is current, so it is never marked stale), `locator` (where the hook ran).

The deck shows a stale `working` session (no event for 10 minutes, not `live`) as idle.

## Capability matrix

| | herdr | herdr-app | tmux | terminal: tmux pane | terminal: kitty | terminal: WezTerm | terminal: typed |
|---|---|---|---|---|---|---|---|
| Session list from | `herdr agent list` | `herdr-app ls` | Hook state files, plus panes running `claude` or `codex` | Hook | Hook | Hook | Hook |
| Needs the hook | No | No | No (better with: state, title, context) | Yes | Yes | Yes | Yes |
| Tap slot (focus) | Yes | Yes: `agent.focus` switches space and tab | Yes: switches the most recently used client; does not raise the terminal window | Yes | Yes | Yes (`activate-pane`, behaviour unverified) | X11 with xdotool: `windowactivate $WINDOWID`; VS Code: `code <cwd>`; otherwise no (never on GNOME Wayland) |
| Untargeted keys go to | herdr's focused agent | The agent the app has focused | Active pane of the most recently used client | The window with OS focus, via a typer | Same | Same | Same |
| Targeted keys and prompt (Handoff) | Yes | Yes | Yes | Yes | Yes | Yes | No (Handoff refuses) |
| Read screen | Yes | Yes | Yes | Yes | No | No | No |
| New key | `pane split` then `agent start` | `tab.new` | `new-window` | `newSessionCmd` | `newSessionCmd` | `newSessionCmd` | `newSessionCmd` |
| Context meter | Claude agents only (found by session id) | Claude Code only (session id from `~/.claude/sessions`) | From hook `transcript_path` (Claude, Codex) | Same | Same | Same | Same |

The kitty, WezTerm, xdotool, wtype and ydotool drivers were written from documented syntax and have never been run against the real programs. Only their command lines are checked.

## herdr

[herdr](https://herdr.dev) already tracks each agent's state, so the deck reads `herdr agent list` and needs no hook. Target ids are herdr pane ids. If you use the Herdr desktop app instead, see `herdr-app`.

- Config: `herdrSession` adds `--session <name>` to every call. `agentKind` is the `--kind` for New.
- Keys go to `herdr agent send-keys`, prompts to `herdr agent prompt` (herdr refuses while a dialog is open).
- New runs `herdr pane split --cwd <folder> --no-focus`, then `herdr agent start <name> --kind <agentKind> --pane <id>`. Not verified: whether the new pane's shell is ready when `agent start` runs.
- The context meter works for Claude agents only. Other agents (Codex included) get none.
- herdr gives no timestamps, so the deck remembers when it last saw each status change.

Untargeted keys (`current()`) go to herdr's focused agent.

## herdr-app

The Herdr desktop app. It is a different program from the `herdr` command-line program above, with its own session list: a deck pointed at `herdr` shows and focuses panes the desktop app never shows. Pick the backend for the program you actually look at. No hook needed. Target ids are terminal addresses (`t7`).

- List: `herdr-app ls` (every terminal that has an app, across all spaces and tabs) and `herdr-app status` (which agent you are looking at).
- Focus: `herdr-app do agent.focus --terminal <t>`. It switches the window to that agent's tab.
- Keys go to `hc keys <t>`, prompts to `hc send <t>`. `hc send` refuses while the agent is blocked on a dialog; the deck never passes `--force`.
- Read: `hc read <t> --lines <n>`.
- New runs `herdr-app do tab.new --name <folder name> --folder <cwd> --argv '["<agentCmd>"]' --focus false`. `agentCmd` (default `claude`) is the program; it is split on spaces into the argv, so `claude --model x` works and quoted arguments do not. What is shown does not change.
- The titles come from `hc get <t> --json` (cached for 10 s), falling back to the tab name.
- The app knows no agent session id. For Claude Code the deck reads `~/.claude/sessions/<pid>.json` and the `HC_TERMINAL_ID` in `/proc/<pid>/environ`, and takes the newest process per terminal that is not suspended (Ctrl+Z). This is Linux only (`/proc`) and Claude only. Other agents get status and keys, but no context meter and no Handoff (Handoff refuses a session with no session id before sending anything).
- Statuses come from `herdr-app ls`. A finished turn shows `done` until you look at it, then `idle`.
- `herdr-app ls` reports the open window. What it answers with the window closed is not verified.
- `auto` tries herdr-app before herdr: a `herdr` server can keep running in the background with sessions nobody is looking at.

Untargeted keys (`current()`) go to the agent the app has focused.

## tmux

Sessions come from two places: hook state files for panes that still exist, and panes whose process tree contains `claude` or `codex` but that have no hook state (shown as `idle` with the folder name as title). The hook is optional but adds state, title and context.

Setup:

1. Run your agents inside tmux. Hook state files are keyed `tmux_<socket name>_<pane id>`, so a pane keeps its slot across `/clear`.
2. For live state, register the hook: `./install.sh hooks` (Claude Code). For Codex see [EXTENDING.md](EXTENDING.md).
3. `agentCmd` (default `claude`) is what New runs: `tmux new-window -c <folder> <agentCmd>`, on the socket of the most recently used client.

Behaviour:

- Focus runs `switch-client` on the most recently used attached client, then `select-window` and `select-pane`. It cannot raise the terminal window that shows tmux.
- Prompts are sent with `send-keys -l` (literal), then Enter as a separate call 150 ms later. One upstream report says Claude Code ignored Enter after pasted text inside tmux; this is why Enter is separate. Tested against a real tmux server with a fake agent, not a real Claude.
- Untargeted keys (`current()`) go to the active pane of the client with the latest activity. With no attached client they fail.
- `read` uses `capture-pane`, which is what lets Handoff find the file name in the session's own output.
- Only the default socket is listed, plus any socket a hook recorded.

## terminal

For agents in any terminal emulator, including VS Code's integrated terminal. It needs the hook, since there is nothing else to ask. Each session gets a driver chosen from where the hook ran (recorded environment variables):

| Driver | Chosen when | How it works |
|---|---|---|
| tmux | `TMUX_PANE` was set | Same calls as the tmux backend |
| kitty | `KITTY_WINDOW_ID` and `KITTY_LISTEN_ON` set | `kitten @ --to <listen_on> focus-window` and `send-text --match id:<n>` |
| WezTerm | `WEZTERM_PANE` set | `wezterm cli activate-pane` and `send-text --no-paste` |
| typed | anything else | Synthesised keystrokes into the window that has OS focus |

The state file key per terminal is `tmux_<socket>_<pane>`, `kitty_<listen_on name>_<window id>`, `wezterm_<pane>`, `tty_pts-N`, or `sid_<session id>`.

### kitty

kitty needs remote control enabled, and the hook needs to see the socket. In `kitty.conf`:

```
allow_remote_control yes
listen_on unix:/tmp/kitty-{kitty_pid}
```

Restart kitty. Agents started in new windows then have `KITTY_LISTEN_ON` in their environment. Without it a kitty session falls back to `typed`. Behaviour to know: `send-text` may interpret backslash escapes in prompt text (untested).

### WezTerm

No configuration. The deck calls `wezterm cli` and passes `WEZTERM_UNIX_SOCKET` if the hook saw it. `activate-pane` behaviour is undocumented upstream and untested here.

### Typed sessions and typers

Ghostty and other terminals with no remote control on Linux are `typed`. Keystrokes go to whatever window has focus, so only untargeted keys work; Handoff refuses.

`typer` (config) is `auto`, `xdotool`, `wtype` or `ydotool`. `auto` picks:

1. X11 with `xdotool` installed: xdotool.
2. Wayland with `ydotool` installed and its socket present (`$YDOTOOL_SOCKET`, `/tmp/.ydotool_socket`, or `$XDG_RUNTIME_DIR/.ydotool_socket`): ydotool.
3. Wayland, desktop not GNOME, `wtype` installed: wtype. (GNOME's compositor lacks the protocol wtype needs.)
4. Otherwise none. Keys fail with `no typer available — run agents in tmux, kitty with remote control, or WezTerm`, logged once.

ydotool needs its daemon (`ydotoold`) and permission on `/dev/uinput`. The key codes it sends are from the Linux input-event-codes table, from memory, unverified.

Focus for typed sessions: VS Code (`TERM_PROGRAM=vscode`) runs `code <cwd>`; X11 with xdotool runs `xdotool windowactivate $WINDOWID`; anything else cannot be focused. There is no supported way to raise a window on GNOME Wayland. Community extensions exist (Window Calls, Activate Window By Title); their compatibility with current GNOME is unverified and the deck does not use them.

### `current()` and untargeted keys

`current()` returns `null` on this backend, because which terminal has OS focus is unknown. Approve, Reject, Mode, Compact, Ship, Model and Stop therefore go through the typer, into the focused window. Make sure the agent's terminal has focus before pressing them.

### New

Set `newSessionCmd`, for example `"kitty --directory {cwd} claude"`. `{cwd}` is replaced by the shell-quoted folder and the command runs through `sh -c` in the background. Empty means New flashes red.

## Choosing, again

| You have | Use |
|---|---|
| herdr | herdr |
| The Herdr desktop app | herdr-app |
| Agents in tmux | tmux |
| kitty with remote control, or WezTerm | terminal (unverified drivers) |
| Anything else on X11 | terminal, xdotool (status, focus, and keys to the focused window) |
| Anything else on GNOME Wayland | Status only. Move the agents into tmux for control |
