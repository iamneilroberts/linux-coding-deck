// Draws docs/demo.png: the whole deck (3 strip screens + 3x5 keys) from the real face
// functions in src/render.js, with invented sessions only.
//
//   node tools/demo-image.js [out.png]
const fs = require('node:fs');
const path = require('node:path');
const { Resvg } = require('@resvg/resvg-js');
const R = require('../src/render');
const KM = require('../src/keymap');

const KEY = 144;      // face size in the picture
const GAP = 14;
const PAD = 28;
R.setKeySize(KEY);
R.setContextLimits({ warn: 300000, urgent: 360000, max: 400000 });

// Invented. `ctx` is context tokens.
const SESSIONS = [
  { state: 'working', title: 'api refactor', ctx: 372000 },
  { state: 'input', title: 'docs site', ctx: 318000 },
  { state: 'done', title: 'login bug', ctx: 96000 },
  { state: 'error', title: 'build fix', ctx: 41000 },
  { state: 'idle', title: 'release notes', ctx: 12000 },
  null,
];
const PICK = 1; // the slot the knob has picked
const needsYou = SESSIONS.filter(s => s && (s.state === 'input' || s.state === 'error'));
const due = SESSIONS.filter(s => s && s.ctx >= 300000).sort((a, b) => b.ctx - a.ctx);

function face(k) {
  switch (k.action) {
    case 'slot': {
      const svg = R.slotFace(SESSIONS[k.slot], 0);
      return k.slot === PICK
        ? svg.replace(/<\/svg>$/, '<rect x="4" y="4" width="136" height="136" rx="18" fill="none" stroke="#ffffff" stroke-width="8"/></svg>')
        : svg;
    }
    case 'handoff':
      return R.commandFace('handoff', due[0].title.split(/\s+/).slice(0, 2).join(' '), { accent: R.COLORS.error, badge: String(due.length) });
    case 'mode': return R.commandFace('plan', 'Mode');
    case 'compact': return R.commandFace('compact', 'Compact');
    case 'new': return R.commandFace('new', 'New');
    case 'approve': return R.commandFace('approve', 'Approve');
    case 'reject': return R.commandFace('reject', 'Reject');
    case 'ship': return R.commandFace('ship', 'Ship');
    case 'model': return R.modelFace('opus', false);
    case 'next': return R.commandFace('next', 'Needs you', { accent: R.COLORS.error, badge: String(needsYou.length) });
    default: return R.frame('');
  }
}

const strip = [R.stripFace('voice', {}), R.stripFace('stop'), R.stripFace('session', { title: SESSIONS[PICK].title, state: SESSIONS[PICK].state })];
const png = svg => `data:image/png;base64,${R.toPng(svg).toString('base64')}`;

const cols = KM.cols;
const innerW = cols * KEY + (cols - 1) * GAP;
const W = innerW + PAD * 2;
const stripSize = 96;
const stripY = PAD;
const gridY = stripY + stripSize + 30;
const H = gridY + KM.rows * KEY + (KM.rows - 1) * GAP + PAD;

let body = `<rect width="${W}" height="${H}" rx="26" fill="#15161a"/><rect x="2" y="2" width="${W - 4}" height="${H - 4}" rx="24" fill="none" stroke="#2f323a" stroke-width="2"/>`;
strip.forEach((svg, i) => {
  const cx = PAD + i * (KEY + GAP) + KEY / 2;
  body += `<image x="${cx - stripSize / 2}" y="${stripY}" width="${stripSize}" height="${stripSize}" href="${png(svg)}"/>`;
});
body += `<line x1="${PAD}" x2="${W - PAD}" y1="${gridY - 15}" y2="${gridY - 15}" stroke="#2f323a" stroke-width="2" stroke-dasharray="6 6"/>`;
for (const k of KM.keys) {
  const x = PAD + k.col * (KEY + GAP);
  const y = gridY + k.row * (KEY + GAP);
  body += `<image x="${x}" y="${y}" width="${KEY}" height="${KEY}" href="${png(face(k))}"/>`;
}
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${body}</svg>`;
const out = process.argv[2] || path.join(__dirname, '..', 'docs', 'demo.png');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, new Resvg(svg, { font: { loadSystemFonts: true, defaultFontFamily: 'DejaVu Sans' } }).render().asPng());
console.log(`wrote ${out} (${W}x${H})`);
