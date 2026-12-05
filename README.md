# linux-coding-deck

A Linux controller for the **VSDinside Stream Dock N1** macro pad (also sold as **VSD N1** and **Basicolor N1**; USB ID `5548:1002`, `lsusb` shows `HOTSPOTEKUSB HID DEMO`). It drives the pad directly over USB HID from Node.js, with no vendor software.

Each of the 15 LCD keys can show one AI coding-agent session (Claude Code, Codex CLI, others) coloured by state: working, needs you, done, error, idle. A bar on each key shows how full that session's context window is. Other keys send Enter, Esc, Shift+Tab, `/compact`, and similar to the session you are looking at. A Handoff key runs `/handoff`, `/clear` and `/pickup` for you.

The **MiraBox N1** (USB `6603:1000`) has the same shape (15 keys, 3 small screens, one knob) but a different USB ID. It is untested and not claimed as supported.

<p align="center"><img src="docs/demo.png" width="300" alt="The deck layout drawn from the app's own face code with invented sessions: six slots in blue, yellow, green, red, grey and empty, a Needs-you key, Mode, Compact, Ship, New, Model and Handoff keys, and Voice, Stop and knob screens on top."></p>

This is a Linux port and rewrite of [DandanITman/UltimateVibeController](https://github.com/DandanITman/UltimateVibeController) (Windows only, MIT). See [Credits](#credits).

## What the keys do

```
 [ Voice ]  [ Stop ]  [ Knob: picked session ]     <- 3 small screens; Voice and Stop are round buttons
 +--------+--------+--------+
 | slot 1 | slot 2 | slot 3 |
 | slot 4 | slot 5 | slot 6 |
 | Approve| Reject |Needs you|
 | Mode   | Compact| Ship   |
 | New    | Model  | Handoff|
 +--------+--------+--------+
```

Actions fire on release. Holding a key for more than 0.7 s counts as a hold. Keys that go to "the current session" are described per backend in [docs/BACKENDS.md](docs/BACKENDS.md).

| Key | Tap | Hold |
|---|---|---|
| Slots 1-6 | Jump to that session | Hide it until it does something new |
| Approve | Enter | |
| Reject | Esc | Ctrl+U (clear the message box) |
| Needs you | Jump to the session that has waited longest | Flip slots 1-6 / 7-12 |
| Mode | Shift+Tab (normal, accept edits, plan) | |
| Compact | Types `/compact` | Types `clearCmd` (`/clear`) |
| Ship | Types `push` | Types `/code-review` |
| New | New session in a folder (see below) | |
| Model | Types `/model <next of models>` | Back to the first model |
| Handoff | [Handoff run](#the-handoff-key) | |
| Voice (round) | Runs `voiceCmd` (does nothing without one) | |
| Stop (round) | Esc | |
| Knob | Turn: move a white ring across the filled slots (stops at the first and last; clears after 10 s). Press: jump to the ringed session | |

The Model key shows the last model the deck asked for. Nothing can read the real model back.

New starts the agent in the folder of the session the knob has ringed, else the session you are looking at, else your home directory. How it starts depends on the backend: `herdr-app`, `herdr`, `tmux`, `terminal`.

`src/keymap.js` also defines Plan, Project and Page actions that are not on the default grid. Edit the `GRID` array at the top of that file to rearrange. Adding an action is covered in [docs/EXTENDING.md](docs/EXTENDING.md).

## Status colours and the context meter

| Slot looks like | Meaning |
|---|---|
| Blue, flickering | Working |
| Yellow | Needs you: permission prompt, a question, or a plan to approve |
| Green | Done (the turn finished) |
| Red | Error (for example an API failure) |
| Dark with a grey outline | Idle |
| Dashed outline | Empty slot |

The slot shows the first two words of the session title. For hook-tracked sessions the title is your first prompt. For herdr and herdr-app it is the terminal title. A tmux pane with no hook data shows its folder name. The knob screen shows the full title of the picked session.

The dark band at the bottom of a slot shows context size in thousands of tokens and a bar. It is grey below `ctxWarn` (300k), orange from there, red from `ctxUrgent` (360k), and the bar is full at `ctxMax` (400k). Those defaults are tuned for Claude. Codex has a smaller window and there is no per-agent setting. With no transcript to read, the band shows the state name instead. During a Handoff run it shows the step.

Context size comes from the tail of the session transcript: `~/.claude/projects/...` for Claude, the rollout file for Codex (inferred from one sample, not documented by OpenAI).

## Backends

The backend decides where sessions come from and where keys go. `backend: "auto"` (the default) uses herdr-app if `herdr-app ls` answers, else herdr if `herdr agent list` answers, else tmux if a server is running on the default socket, else terminal. The choice is logged at startup.

| | herdr | herdr-app | tmux | terminal |
|---|---|---|---|---|
| Session list from | `herdr agent list` | `herdr-app ls` | Hook state files, plus panes running `claude` or `codex` | Hook state files |
| Hook needed | No | No | Better with it (state, title, context) | Yes |
| Tap slot focuses | Yes | Yes (switches space and tab) | Yes (switches the tmux client; does not raise the window) | tmux pane: yes. kitty, WezTerm: yes (untested). Others: X11 with xdotool, or VS Code via `code <cwd>`; never on GNOME Wayland |
| Untargeted keys go to | herdr's focused agent | The agent the app has focused | Active pane of the most recently used client | The window that has OS focus, through a typer (xdotool, ydotool, wtype) |
| Handoff works | Yes | Claude Code only | Yes | Only in tmux panes, kitty and WezTerm |

Which to pick:

- **herdr** if you already use it. Nothing to install in the agents.
- **herdr-app** if you use the Herdr desktop app. Nothing to install in the agents.
- **tmux** if you can run your agents inside it. This is the recommended route on Linux, and the only one that is dependable under Wayland.
- **terminal** for everything else. On GNOME Wayland, plain terminals (GNOME Terminal, Ghostty, and so on) are status-only: the pad shows state but tap-to-focus does nothing, and untargeted keys fail unless `ydotoold` is running. Run the agent in tmux, or in kitty with remote control, or WezTerm.

The full capability matrix and per-backend setup are in [docs/BACKENDS.md](docs/BACKENDS.md).

## Quick start

Needs Node 20 or newer, and Linux. Steps 1-3 are about 5 minutes.

1. Install.

   ```
   git clone https://github.com/iamneilroberts/linux-coding-deck && cd linux-coding-deck && npm install
   ```

   `node-hid` normally installs a prebuilt binary. If npm has to compile it you need a C++ toolchain and the libudev headers.

2. Allow your user to open the pad. Most distros need a udev rule.

   ```
   ./install.sh udev
   ```

   It prints the rule and two `sudo` commands; it runs nothing itself. Install the rule, then unplug and replug the pad.

3. Check the hardware.

   ```
   npm run selftest
   ```

   It brings the pad up, ramps brightness, draws a numbered grid and logs your key presses for 30 s. Brightness changing does not prove the mode is right (see below). If no grid appears, the pad is not in Console mode: while the test is still running, press and hold the knob, turn it to Console and release. The test redraws the grid a second later.

4. Put the pad in Console mode. The pad has three modes: Numpad, Calculator and Console. Only Console lets this app draw. If you did not already pick it during the self-test, start the deck, then press and hold the knob, turn it to Console, and release.

   ```
   npm start
   ```

   Console is only offered while a host is sending heartbeats, so the deck has to be running. When you pick it, the pad blanks its own screen. The deck waits 1 s, then redraws everything. The app also sends the vendor's `MOD` command at startup, but the unit tested here ignores it, so do not rely on it. Details in [Troubleshooting](#troubleshooting).

5. Register the hook (every backend except herdr and herdr-app). It writes one small state file per terminal, which is how the deck learns what each agent is doing.

   ```
   ./install.sh hooks
   ```

   It backs up `~/.claude/settings.json`, adds `hooks/deck-hook.mjs` for 11 events, and does nothing if they are already there. Add `--dry-run` to preview. Restart your Claude Code sessions afterwards. For Codex and other agents see [docs/EXTENDING.md](docs/EXTENDING.md).

6. Run it for good.

   ```
   ./install.sh install
   ```

   This writes `~/.config/systemd/user/coding-deck.service`, enables it and starts it. Remove it with `./install.sh uninstall`. `./install.sh status` shows what is installed. Under systemd the deck only sees your `PATH` as it was at install time and the user manager's environment. If a typer or `herdr` is not found, check `journalctl --user -u coding-deck.service` and `~/.local/state/coding-deck/deck.log`.

Only one deck runs at a time (a second one exits). Set `DECK_VERBOSE=1` to echo the log to the terminal.

## The Handoff key

When a session's context is getting full, Handoff hands its work to a fresh session. Tap it and the deck does this to one session:

1. Sends `handoffCmd` (`/handoff`) and waits for the turn to finish (up to 20 minutes).
2. Looks for new files matching `handoffGlob` (`pause-*.md`) in the handoff folders. It needs exactly one that came from this session: named in the session's own screen output, or containing the session's transcript path or session id.
3. Sends `clearCmd` (`/clear`) and waits up to 20 s for the session id to change.
4. Sends `pickupCmd` with `{file}` replaced by the verified path (`/pickup <file>`).

`/handoff` and `/pickup` are skills from [iamneilroberts/claude-skills](https://github.com/iamneilroberts/claude-skills). The deck does not ship them. Any other commands work: set `handoffCmd`, `clearCmd`, `pickupCmd`, `handoffGlob` and `handoffDirs` in the config.

Which session: the one the knob has ringed, else the session with the most context above `ctxWarn`. If neither exists, the key flashes red. The key face shows the step while running, DONE or FAILED afterwards (tap to dismiss), and otherwise a count of sessions over `ctxWarn` (red at `ctxUrgent`).

Safety rules, enforced in `src/handoff.js`:

- Only on sessions the backend can address directly. Never by typing into whatever window has focus, so it refuses `typed` terminal sessions.
- Only when the session is idle or done, never mid-turn.
- Never sends `/clear` unless exactly one new handoff file is proven to belong to this session.
- Sends `/pickup` only after the session id has changed.
- State is in memory. If the deck restarts mid-run, nothing more is sent. If `/clear` is not confirmed, the log has the `/pickup` command to run by hand.

Handoff folders searched: `handoffDirs`, `<git toplevel>/docs/summaries`, `<cwd>/docs/summaries`, and the `handoffs` folder under whatever `~/.claude/coordination/resolve-coord-dir.sh` prints, if that script exists.

## Configuration

`~/.config/coding-deck/config.json` (honours `XDG_CONFIG_HOME`). Every key is optional. State and the log live in `~/.local/state/coding-deck/` (`deck.log`, `deck.pid`, `slots.json`, `state/`). `CODING_DECK_DIR` puts both in one folder, for tests; the hook must see the same value as the deck. Restart the deck after editing; backend, typer, `slotCount` and the pad keys are read only at startup.

| Key | Default | Meaning |
|---|---|---|
| `backend` | `"auto"` | `auto`, `herdr-app`, `herdr`, `tmux` or `terminal` |
| `herdrSession` | `""` | herdr: pass `--session <name>` to every herdr call |
| `agentKind` | `"claude"` | herdr: `--kind` for New |
| `agentCmd` | `"claude"` | tmux, herdr-app: command New runs in a new window or tab |
| `newSessionCmd` | `""` | terminal: shell command for New; `{cwd}` becomes the quoted folder. Empty: New flashes red |
| `typer` | `"auto"` | terminal: `auto`, `xdotool`, `wtype` or `ydotool` |
| `voiceCmd` | `""` | Shell command the Voice button runs (detached) |
| `models` | `["opus","sonnet","haiku"]` | What the Model key cycles through |
| `handoffCmd` | `"/handoff"` | Handoff step 1 |
| `clearCmd` | `"/clear"` | Handoff step 3; also Compact held |
| `pickupCmd` | `"/pickup {file}"` | Handoff step 4 |
| `handoffGlob` | `"pause-*.md"` | Handoff file name pattern (`*` and `?`) |
| `handoffDirs` | `[]` | Extra folders to search (`~` expanded) |
| `windowHours` | `12` | Sessions with no event for this long are hidden |
| `projectCount` | `5` | Recent projects the (non-default) Project key cycles |
| `slotCount` | `12` | Slots: 6 keys x 2 pages. Sessions keep their order; when one ends, the later ones move up |
| `ctxWarn` / `ctxUrgent` / `ctxMax` | `300000` / `360000` / `400000` | Meter orange / red / full, in tokens |
| `brightness` | `60` | Pad brightness, 0-100 |
| `modeByte` | `0x33` | Byte sent with `MOD` at startup. JSON has no hex: write `51` |
| `keyPx` / `stripPx` | `96` / `80` | Image size for keys / strip screens. Wrong size shows as cropped or small art |
| `slotScheme` | `"identity"` | `identity` or `flip-rows`. Use `flip-rows` if `selftest` shows the grid upside down |

Defaults live in `src/paths.js`.

## Troubleshooting

**The pad shows a numpad or calculator and ignores the deck.** It is not in Console mode. With the deck running, press and hold the knob, turn to Console, release. Console only appears in that menu while a host is sending heartbeats. Brightness still works in every mode, so "the backlight changes" proves nothing about the mode. If you see a "VSD Inside" logo or a blank screen in Console mode, the pad is there but nothing is drawing: start the deck. Whether the pad stays in Console mode across a replug is not verified; if it reverts, pick it again.

**Keys type digits into my editor.** The pad is in Numpad mode and acts as a keyboard on its second USB interface. Same fix: switch to Console mode. Stop the deck first if you need the numpad.

**Permission denied on the hidraw device.** Install the udev rule (`./install.sh udev`), reload udev, replug. `deck.log` will contain `open failed:` lines. On the machine this was developed on, permissions happened to be open already, so the rule is untested here.

**Keys are blank.** Check `~/.local/state/coding-deck/deck.log` for `pad entered Console mode; redrawing`. No such line means the pad has not reported Console mode: use the knob menu. Also make sure no other program has the pad open. If art is cropped, try `keyPx` 100.

**Slots are empty.** Without herdr or herdr-app, sessions only appear once the hook has fired. Run `./install.sh status`, restart your agent sessions, and send a prompt. Only interactive sessions (CLI, desktop app, VS Code extension) are tracked. Check `windowHours`. A tmux pane running `claude` or `codex` with no hook data shows as idle with its folder name.

**Keys do nothing under Wayland.** Without a targeted driver the deck types into the focused window, and GNOME Wayland offers no tool for that without `ydotoold`. `deck.log` says `no typer available`. Run the agents in tmux (the keys then go to the pane directly), or start `ydotoold` and see [docs/BACKENDS.md](docs/BACKENDS.md).

**Approve picked the wrong option.** Approve sends Enter, which accepts whatever the dialog has highlighted. Claude Code's permission prompts highlight "Yes". Its folder-trust dialog highlighted "No, exit" in testing, so answer that one from the keyboard.

**tmux panes on a non-default socket are missing.** The tmux backend scans the default socket, plus any socket named in a hook state file. A pane on `tmux -L <name>` appears after its first hook event.

**"another deck is already running".** Only one process may use the pad. Stop the other one (`systemctl --user stop coding-deck`, or kill the pid in `deck.pid`).

Low-level tools: `node tools/probe.js watch` dumps raw input reports, `node tools/learn.js` records your pad's input map, `node tools/brightness.js` tests that the pad listens at all. Never send the `LOG` command; it writes the boot logo to ROM. Protocol details: [reference/protocol-notes.md](reference/protocol-notes.md).

## What is verified

Edit this table as things get tested.

| Area | Status |
|---|---|
| Opening the pad, drawing images, Console-mode redraw | Verified on the pad |
| Key and knob input | Verified on the pad, including through the polling reader |
| Clean shutdown | Verified on the pad: 40 of 40 clean exits with the polling reader |
| herdr: session list | Verified on the pad |
| herdr: tap-to-focus | Changes herdr's focused pane (checked with `herdr pane layout`). Not seen in the herdr terminal UI; the first test watched the Herdr desktop app, which is a different program |
| herdr: New key, prompt, keys, read | Verified against a throwaway herdr session, not from the pad |
| herdr-app: session list, tap-to-focus, context size | Verified against the live desktop app (Herdr 0.1.20, herdr-core 0.1.23). Tap-to-focus was also confirmed from the pad with the same commands in a development build, not yet with this backend file |
| herdr-app: read, prompt, keys, New | Run through the backend against throwaway terminals and a throwaway tab. Not pressed from the pad into a live agent |
| tmux backend with real Claude Code: hook states, prompt, keys, context size | Verified against a real tmux server, not from the pad |
| Handoff flow (`/handoff`, verify file, `/clear`, `/pickup <file>`) | Verified end to end with real Claude Code in tmux (15 s). Not yet run from the pad, and not yet run through herdr or herdr-app |
| Slot faces and context meter display | Rendered and checked as images; not yet seen on the pad |
| Terminal backend: kitty, WezTerm, xdotool, wtype, ydotool | Command lines unit-tested only; never run |
| Hooks inside the VS Code extension | Not verified |
| Codex CLI: hook states, context size | Not verified (hook shape taken from Codex's docs; context formula inferred from one sample) |
| udev rule | Not verified (the development machine had open permissions) |

Known gaps: Codex `Interrupt` is not mapped, so an interrupted Codex session shows working until its next event or the 10-minute stale rule. herdr Codex agents get no context meter. herdr-app finds session ids for Claude Code only. Codex context size is inferred from one sample.

## Credits

[DandanITman/UltimateVibeController](https://github.com/DandanITman/UltimateVibeController) is the original (Windows). This repo builds on its protocol work.

The protocol came from reading other people's work:
[MiraboxSpace/StreamDock-Device-SDK](https://github.com/MiraboxSpace/StreamDock-Device-SDK),
[4ndv/mirajazz](https://github.com/4ndv/mirajazz),
[stevemurr/streamdock](https://github.com/stevemurr/streamdock),
[bitfocus/companion-surface-mirabox-stream-dock](https://github.com/bitfocus/companion-surface-mirabox-stream-dock),
and [rahimnathwani/dockctl](https://github.com/rahimnathwani/dockctl).

## Licence

MIT. Copyright (c) 2026 DandanITman, and (c) 2026 iamneilroberts for the Linux port. See [LICENSE](LICENSE).
