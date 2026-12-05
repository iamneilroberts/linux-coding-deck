// What each physical control on the pad does.
//
// The VSD N1 has 15 LCD keys in 3 columns x 5 rows, 2 round buttons above them, and a knob.
// Change the grid below to rearrange; nothing else needs touching.
//
// Actions (untargeted ones go to the session you are looking at, see backends/index.js):
//   slot      one agent session. Tap: jump to it. Hold: hide it until it does something new.
//   new       new agent session, in the chosen project's folder
//   approve   Enter (approve the open prompt)
//   reject    Tap: Esc (deny). Hold: Ctrl+U (clear the message box).
//   stop      Esc (stop the agent)
//   mode      Shift+Tab (normal -> accept edits -> plan)
//   compact   Tap: /compact. Hold: /clear.
//   ship      Tap: types "push". Hold: /code-review.
//   plan      Tap: /plan. Hold: /code-review.
//   model     Tap: next model in config "models". Hold: back to the first.
//   handoff   Tap: /handoff -> /clear -> /pickup <file> on the fullest session (or the knob's pick).
//   next      count of sessions waiting on you. Tap: jump to the longest wait. Hold: flip page.
//   project   Tap: next recent project. Hold: all projects.
//   page      Tap: slots 1-6 / 7-12.
//   voice     runs config "voiceCmd" (dim and inert without one)
//
// Grid order is top-to-bottom, left-to-right. `null` leaves a key dark.
const GRID = [
  ['slot', 'slot', 'slot'],
  ['slot', 'slot', 'slot'],
  ['approve', 'reject', 'next'],
  ['mode', 'compact', 'ship'],
  ['new', 'model', 'handoff'],
];

// The 2 round buttons, in the order the device reports them.
const ROUND = ['voice', 'stop'];

// The three small screens on the top strip are image slots 16, 17 and 18. They are the
// displays for the two round buttons (same order as ROUND) and the knob: in the pad's own
// calculator face they showed *, / and a brightness icon, matching the marks on the case.
const STRIP = ['voice', 'stop', 'session']; // knob screen: the session the knob has picked

// Build a flat key index -> action table. Index 0 is the top-left LCD key.
function build() {
  const keys = [];
  let slotNo = 0;
  GRID.forEach((row, r) => {
    row.forEach((action, c) => {
      keys.push({
        index: keys.length,
        row: r,
        col: c,
        action: action || 'blank',
        // Slots are numbered in grid order, and page 2 adds slotsPerPage to this.
        slot: action === 'slot' ? slotNo++ : null,
      });
    });
  });
  return { keys, slotsPerPage: slotNo, round: ROUND, strip: STRIP, cols: GRID[0].length, rows: GRID.length };
}

const MAP = build();

// A press longer than this is a hold (see the Hold column in the action list above).
const HOLD_MS = 700;

module.exports = { ...MAP, GRID, STRIP, HOLD_MS };
