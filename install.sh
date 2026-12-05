#!/usr/bin/env bash
# Installer for linux-coding-deck. Run `./install.sh help` for the subcommands.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UNIT_NAME="coding-deck.service"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
UNIT_FILE="$UNIT_DIR/$UNIT_NAME"
CLAUDE_DIR="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
SETTINGS="$CLAUDE_DIR/settings.json"
HOOK_SCRIPT="$REPO/hooks/deck-hook.mjs"
RULE_SRC="$REPO/udev/70-coding-deck.rules"
RULE_DST="/etc/udev/rules.d/70-coding-deck.rules"
HOOK_EVENTS="SessionStart UserPromptSubmit PreToolUse PostToolUse PostToolUseFailure PermissionRequest PermissionDenied Notification Stop StopFailure SessionEnd"

DRY=0
CMD=""
for arg in "$@"; do
  case "$arg" in
    --dry-run|-n) DRY=1 ;;
    -h|--help) CMD="help" ;;
    *) if [ -z "$CMD" ]; then CMD="$arg"; else echo "unexpected argument: $arg" >&2; exit 2; fi ;;
  esac
done

usage() {
  cat <<'USAGE'
Usage: ./install.sh <command> [--dry-run]

  install     npm install if needed, write a systemd --user unit, enable and start it
  uninstall   stop and disable the unit, remove the unit file
  hooks       register hooks/deck-hook.mjs in Claude Code's settings.json (backup first)
  udev        print the udev rule and the two sudo commands to install it (runs nothing)
  status      show what is installed

--dry-run prints what would change and changes nothing.
Environment: CLAUDE_CONFIG_DIR (default ~/.claude), XDG_CONFIG_HOME (default ~/.config).
USAGE
}

say() { printf '%s\n' "$*"; }
# Run a command, or only print it under --dry-run.
run() {
  if [ "$DRY" = 1 ]; then say "[dry-run] $*"; else "$@"; fi
}

need_node() {
  command -v node >/dev/null 2>&1 || { say "node is not on PATH (Node 20 or newer is required)" >&2; exit 1; }
}

unit_text() {
  local node_bin
  node_bin="$(command -v node)"
  cat <<UNIT
[Unit]
Description=linux-coding-deck (VSD N1 pad controller)

[Service]
Type=simple
ExecStart=$node_bin $REPO/src/main.js
WorkingDirectory=$REPO
Environment="PATH=${PATH//%/%%}"
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
UNIT
}

cmd_install() {
  need_node
  if [ ! -d "$REPO/node_modules/node-hid" ]; then
    say "installing npm dependencies"
    if [ "$DRY" = 1 ]; then say "[dry-run] (cd $REPO && npm install)"; else (cd "$REPO" && npm install); fi
  else
    say "npm dependencies already installed"
  fi
  say "writing $UNIT_FILE"
  if [ "$DRY" = 1 ]; then
    say "[dry-run] unit file contents:"
    unit_text | sed 's/^/    /'
  else
    mkdir -p "$UNIT_DIR"
    unit_text > "$UNIT_FILE"
  fi
  run systemctl --user daemon-reload
  run systemctl --user enable --now "$UNIT_NAME"
  [ "$DRY" = 1 ] || say "done. Logs: journalctl --user -u $UNIT_NAME, and the deck's own log under ~/.local/state/coding-deck/deck.log"
}

cmd_uninstall() {
  run systemctl --user disable --now "$UNIT_NAME" || say "(unit was not enabled)"
  if [ -f "$UNIT_FILE" ]; then
    run rm -f "$UNIT_FILE"
  else
    say "no unit file at $UNIT_FILE"
  fi
  run systemctl --user daemon-reload
}

# Edits settings.json with node. Prints "changed", "unchanged" or fails on bad JSON.
# MODE is "check" (no writes) or "write" (backup, then write).
hooks_edit() {
  SETTINGS="$SETTINGS" HOOK_SCRIPT="$HOOK_SCRIPT" HOOK_EVENTS="$HOOK_EVENTS" MODE="$1" node - <<'NODE'
const fs = require('node:fs');
const { SETTINGS, HOOK_SCRIPT, HOOK_EVENTS, MODE } = process.env;
const command = `node "${HOOK_SCRIPT}"`;
let cfg = {};
let existed = false;
try {
  const raw = fs.readFileSync(SETTINGS, 'utf8');
  existed = true;
  cfg = raw.trim() ? JSON.parse(raw) : {};
} catch (e) {
  if (e.code !== 'ENOENT') { console.error(`cannot read ${SETTINGS}: ${e.message}`); process.exit(1); }
}
if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) { console.error(`${SETTINGS} is not a JSON object`); process.exit(1); }
if (cfg.hooks === undefined) cfg.hooks = {};
if (typeof cfg.hooks !== 'object' || cfg.hooks === null || Array.isArray(cfg.hooks)) { console.error('"hooks" in settings.json is not an object'); process.exit(1); }
const mine = h => h && h.type === 'command' && typeof h.command === 'string' && /deck-hook\.mjs"?\s*$/.test(h.command);
let changed = false;
const notes = [];
for (const ev of HOOK_EVENTS.split(' ')) {
  if (cfg.hooks[ev] === undefined) cfg.hooks[ev] = [];
  if (!Array.isArray(cfg.hooks[ev])) { console.error(`hooks.${ev} is not an array`); process.exit(1); }
  let found = false;
  for (const group of cfg.hooks[ev]) {
    for (const h of (group && group.hooks) || []) {
      if (!mine(h)) continue;
      found = true;
      if (h.command !== command) { notes.push(`${ev}: updated path ${h.command} -> ${command}`); h.command = command; changed = true; }
    }
  }
  if (!found) { cfg.hooks[ev].push({ hooks: [{ type: 'command', command }] }); notes.push(`${ev}: added`); changed = true; }
}
if (!changed) { console.log('unchanged'); process.exit(0); }
notes.forEach(n => console.log(`  ${n}`));
if (MODE === 'write') {
  if (existed) {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    const backup = `${SETTINGS}.bak-${stamp}`;
    fs.copyFileSync(SETTINGS, backup);
    console.log(`  backup: ${backup}`);
  } else {
    fs.mkdirSync(require('node:path').dirname(SETTINGS), { recursive: true });
  }
  fs.writeFileSync(SETTINGS, JSON.stringify(cfg, null, 2) + '\n');
}
console.log(MODE === 'write' ? 'changed' : 'would change');
NODE
}

cmd_hooks() {
  need_node
  [ -f "$HOOK_SCRIPT" ] || { say "missing $HOOK_SCRIPT" >&2; exit 1; }
  say "settings file: $SETTINGS"
  local mode=write
  [ "$DRY" = 1 ] && mode=check
  [ "$DRY" = 1 ] && say "[dry-run] nothing will be written"
  hooks_edit "$mode"
  say "Codex CLI uses the same script with --agent codex; see docs/EXTENDING.md."
}

cmd_udev() {
  say "Rule ($RULE_SRC):"
  sed 's/^/    /' "$RULE_SRC"
  say ""
  say "Install it with:"
  say "    sudo cp $RULE_SRC $RULE_DST"
  say "    sudo udevadm control --reload-rules && sudo udevadm trigger"
  say "Then unplug and replug the pad. Nothing was run."
}

cmd_status() {
  say "repo:        $REPO"
  say "node:        $(command -v node >/dev/null 2>&1 && node -v || echo 'not found')"
  if [ -d "$REPO/node_modules/node-hid" ]; then say "npm deps:    installed"; else say "npm deps:    missing (run npm install)"; fi
  if [ -f "$UNIT_FILE" ]; then say "unit file:   $UNIT_FILE"; else say "unit file:   not installed"; fi
  if command -v systemctl >/dev/null 2>&1; then
    say "service:     enabled=$(systemctl --user is-enabled "$UNIT_NAME" 2>/dev/null || true) active=$(systemctl --user is-active "$UNIT_NAME" 2>/dev/null || true)"
  fi
  if [ -f "$RULE_DST" ]; then say "udev rule:   installed"; else say "udev rule:   not installed (./install.sh udev)"; fi
  if command -v node >/dev/null 2>&1 && [ -f "$SETTINGS" ]; then
    say "hooks:       $(hooks_edit check 2>&1 | tail -n 1 | sed 's/^unchanged$/registered/; s/^would change$/not (fully) registered, run: .\/install.sh hooks/')"
  else
    say "hooks:       no settings file at $SETTINGS"
  fi
}

case "$CMD" in
  install) cmd_install ;;
  uninstall) cmd_uninstall ;;
  hooks) cmd_hooks ;;
  udev) cmd_udev ;;
  status) cmd_status ;;
  help|"") usage ;;
  *) say "unknown command: $CMD" >&2; usage >&2; exit 2 ;;
esac
