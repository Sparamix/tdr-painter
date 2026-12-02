#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Giorgi Maghlakelidze. Part of TDR Painter (Sparamix).
// Writes the built-in examples to examples/*.json. The JSON files are the source of truth that build.js
// bundles into the page; this script only exists to regenerate the built-in set reproducibly.
// Community examples don't need it: export JSON from the page, add an "example" block, open a PR.
'use strict';
const fs = require('fs');
const path = require('path');
const PJ = require('../src/project.js');
const E = require('../src/engine.js');

const NS = 500;
const OUT = path.join(__dirname, '..', 'examples');
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
fs.mkdirSync(OUT, { recursive: true });

const C = (x, pF, extra) => ({ type: 'C', x, value: pF, count: 1, pitch: 0.15, locked: false, ...extra });
const L = (x, nH, extra) => ({ type: 'L', x, value: nH, count: 1, pitch: 0.15, locked: false, ...extra });
const R = (x, ohm, extra) => ({ type: 'R', x, value: ohm, count: 1, pitch: 0.15, locked: false, ...extra });
const STUB = (x, mil, z, extra) => ({ type: 'stub', x, stubZ: z, stubLen: mil, end: 'open', count: 1, pitch: 0.15, locked: false, ...extra });

function example({ slug, order, category, name, note, params = {}, paint, peel = false, elements = [], view = null, isDefault = false, author = 'TDR Painter' }) {
  const P = PJ.normalizeLoss({ ...PJ.DEFAULTS, ...params });
  const prof = new Float64Array(NS).fill(P.z0);
  const cellX = (i) => (i + 0.5) / NS * P.lenIn;
  const t = {
    fill: (z) => prof.fill(z),
    bump(xc, wIn, dz) {
      const s = wIn / 2;
      for (let i = 0; i < NS; i++) { const u = (cellX(i) - xc) / s; if (Math.abs(u) < 4) prof[i] += dz * Math.exp(-0.5 * u * u); }
    },
    /** Set every cell from fn(x in inches). */
    set(fn) { for (let i = 0; i < NS; i++) prof[i] = fn(cellX(i)); },
    plateau(xa, xb, level, ramp) {
      const r = Math.max(1e-6, Math.min(ramp, (xb - xa) / 3));
      for (let i = 0; i < NS; i++) {
        const x = cellX(i);
        if (x < xa || x > xb) continue;
        const sh = x < xa + r ? (x - xa) / r : x > xb - r ? (xb - x) / r : 1;
        prof[i] += (level - prof[i]) * sh;
      }
    },
  };
  if (paint) paint(t, P.lenIn);
  if (peel) peelLoss(prof, elements, P);
  const obj = {
    format: PJ.FORMAT, formatVersion: PJ.FORMAT_VERSION, app: pkg.version, name, savedAt: '2026-11-01T00:00:00.000Z',
    params: P,
    profile: { cells: NS, runs: PJ.encodeProfile(prof) },
    elements,
    ...(view ? { view } : {}),
    example: { category, order, note, author, ...(isDefault ? { default: true } : {}) },
  };
  const file = path.join(OUT, `${String(order).padStart(2, '0')}-${slug}.json`);
  fs.writeFileSync(file, JSON.stringify(obj, null, 1) + '\n');
  console.log('wrote', path.relative(process.cwd(), file));
}

/** A digitized profile from tools/data: { t, z } with t the one-way time in ps from the start of the channel. */
function readProfile(name) {
  const rows = fs.readFileSync(path.join(__dirname, 'data', name), 'utf8').trim().split('\n').slice(1).map((l) => l.split(',').map(Number));
  return { t: rows.map((r) => r[0]), z: rows.map((r) => r[1]) };
}
function interp(xs, ys, x) {
  if (x <= xs[0]) return ys[0];
  if (x >= xs[xs.length - 1]) return ys[ys.length - 1];
  let k = 1; while (xs[k] < x) k++;
  return ys[k - 1] + (ys[k] - ys[k - 1]) * (x - xs[k - 1]) / (xs[k] - xs[k - 1]);
}

/** For a profile painted from a reference TDR (a measured or simulated trace): it already shows the channel's loss (the slow creep up,
 * and with a lossy dielectric a slightly lower level), and the page adds its own on top. This takes the page's share
 * back out, so the page's TDR follows the reference and switching to Lossless shows the impedance underneath.
 * The loss effect is the page's TDR with loss minus without, smoothed over ±wIn so sharp features are left alone;
 * three passes, since the effect depends a little on the profile it is taken from. */
function peelLoss(prof, elements, P, wIn = 0.3) {
  const target = Float64Array.from(prof);
  const tdrCells = (Q) => {
    const prep = E.prepare(Q), s = E.solve(prep, E.buildCascade(prof, elements, Q));
    const T = Q.lenIn * 0.0254 / prep.vRef, r = E.tdr(prep, s.s11r, s.s11i, 2.2 * T);
    const z = Array.from(r.rho, (x) => Q.zTx * (1 + x) / (1 - x));
    return Array.from({ length: NS }, (_, i) => interp(r.t, z, 2 * (i + 0.5) / NS * T));
  };
  const h = Math.max(1, Math.round(wIn / P.lenIn * NS));
  for (let pass = 0; pass < 3; pass++) {
    const lossy = tdrCells(P), ideal = tdrCells({ ...P, lossless: true, condLossless: true, dielLossless: true });
    const d = lossy.map((v, i) => v - ideal[i]);
    for (let i = 0; i < NS; i++) {
      let sum = 0, n = 0;
      for (let j = Math.max(0, i - h); j <= Math.min(NS - 1, i + h); j++) { sum += d[j]; n++; }
      prof[i] = target[i] - sum / n;
    }
  }
}

for (const f of fs.readdirSync(OUT)) if (/^\d\d-.*\.json$/.test(f)) fs.unlinkSync(path.join(OUT, f));

/* ---------------- Basics ---------------- */
example({
  slug: 'clean-line', order: 10, category: 'Basics', name: 'Clean 50 Ω line',
  note: 'A matched, lossy 2 in stripline and nothing else. S11 stays far down, and all of the insertion loss is conductor and dielectric loss: the power plot shows it as absorbed, not reflected.',
});
example({
  slug: 'impedance-tolerance', order: 11, category: 'Basics', name: '45 Ω trace (impedance tolerance)',
  note: 'The whole trace is 10% low. The TDR reads about 45 Ω at the start and creeps up with the line’s loss, and S11 ripples with nulls every 1/(2τ) ≈ 1.6 GHz, where τ is the one-way delay. Change the Length and watch the ripple spacing follow.',
  paint: (t) => t.fill(45),
});
example({
  slug: 'painted-taper', order: 12, category: 'Basics', name: 'Painted taper 50 → 40 → 50 Ω',
  note: 'Gradual transitions reflect much less at high frequency than abrupt ones. Store it with Data → Memory, then use Plateau with a small Brush size to paint the same 40 Ω dip with sharp edges, and compare S11 above a few GHz.',
  paint: (t) => t.plateau(0.4, 1.6, 40, 0.4),
});
example({
  slug: 'lossy-creep', order: 13, category: 'Basics', name: 'Lossy creep on a 10 in line',
  note: 'The painted line is flat, yet the TDR climbs along it: series resistance from skin effect adds up with distance, so a lossy line looks like a rising impedance. Tick Lossless in the Conductor panel and the climb disappears.',
  params: { lenIn: 10 },
});

/* ---------------- Discontinuities ---------------- */
example({
  slug: 'shunt-c-series-l', order: 20, category: 'Discontinuities', name: 'Shunt C and series L',
  note: 'Capacitance pulls the TDR down and inductance pushes it up. The area of each feature gives its value: C = −(2/Z₀)∫ρ dt and L = 2Z₀∫ρ dt over round-trip time. Drag either chip and watch the S11 ripple pattern change.',
  elements: [C(0.6, 0.1), L(1.4, 0.25)],
});
example({
  slug: 'via-stub', order: 21, category: 'Discontinuities', name: 'Via stub resonance, 60 mil',
  note: 'An open 60 mil stub notches S21 near v/(4ℓ) ≈ 27 GHz, yet the TDR shows just a capacitive dip, with no sign of the resonance. Select the S chip and drag Stub length: the notch moves while the TDR barely changes. Back-drilling shortens exactly this stub.',
  elements: [C(1.0, 0.08), STUB(1.0, 60, 45)],
});
example({
  slug: 'compensated-pad', order: 22, category: 'Discontinuities', name: 'Pad compensated with series L',
  note: 'A 0.15 pF pad flanked by two 0.19 nH sections behaves like a short 50 Ω line, because √(L/C) ≈ Z₀. Store it with Data → Memory, then untick Enabled on both L chips to see how much the compensation buys in return loss.',
  elements: [L(0.98, 0.19), C(1.0, 0.15), L(1.02, 0.19)],
});
example({
  slug: 'rx-pad-capacitance', order: 23, category: 'Discontinuities', name: 'Rx pad capacitance, 0.25 pF',
  note: 'A capacitive receiver pad at the far end. Return loss degrades with frequency, and the TDR dips right where the line ends. Try the Rx impedance slider to see a resistive mismatch on top of it.',
  elements: [C(2.0, 0.25)],
});

/* ---------------- TDR artifacts ---------------- */
example({
  slug: 'resolution-two-pads', order: 30, category: 'TDR artifacts', name: 'Resolution: two pads 40 mil apart',
  note: 'Two 0.1 pF pads only 40 mil apart. At f_max 50 GHz the TDR rise time blurs them into one dip. Raise f_max to 110 GHz to separate them, or drop it to 20 GHz to merge them completely. The resolution readout under the plot tracks this.',
  elements: [C(0.98, 0.1), C(1.02, 0.1)],
});
example({
  slug: 'masking', order: 31, category: 'TDR artifacts', name: 'Masking: two identical 30 Ω sections',
  note: 'Both sections are painted at exactly 30 Ω, but the TDR reads the second one higher, because less of the step gets through the first. The bounce between the two sections also shows up later as a small ghost. Loss is off so only masking remains.',
  params: { lossless: true },
  paint: (t) => { t.plateau(0.4, 0.6, 30, 0.005); t.plateau(1.2, 1.4, 30, 0.005); },
});
example({
  slug: 'via-stub-ghost', order: 32, category: 'TDR artifacts', name: 'Ghost after a via stub',
  note: 'Look past the via: around 1.8 in the TDR shows an inductive-looking spike, but nothing is painted there. It is the via’s reflection bouncing off the capacitive pad at 0.5 in and coming back, so it travels 2 × (1.1 − 0.5) in further and lands about 0.6 in after the via on the TDR’s distance axis (a little more, because of the stub’s own delay). Remove the pad and the spike disappears.',
  params: { lenIn: 2.5 },
  elements: [C(0.5, 0.25), C(1.1, 0.08), STUB(1.1, 60, 45)],
});

/* ---------------- Realistic channels ---------------- */
example({
  slug: 'board-launch-via', order: 40, category: 'Realistic channels', name: 'Board launch + via stub', isDefault: true,
  note: 'Connector launches at both ends (capacitive pad, then inductive pin) and a via with a 60 mil stub in the middle. A typical first look at a channel: the stub dominates S21 near 27 GHz, the launches set the return loss.',
  paint: (t, len) => { t.bump(0.07, 0.06, -8); t.bump(0.16, 0.05, 7); t.bump(len - 0.07, 0.06, -8); t.bump(len - 0.16, 0.05, 7); },
  elements: [C(1.0, 0.08), STUB(1.0, 60, 45)],
});
example({
  slug: 'serpentine-corners', order: 41, category: 'Realistic channels', name: 'Serpentine, 5 in, corner capacitance',
  note: 'A 5 in trace with 13 U-turns, each made of two 90° corners of about 0.012 pF (Johnson’s figure for an 8 mil, 50 Ω microstrip in FR-4; it scales with trace width). One corner is negligible, but at a regular 0.3 in pitch they add up near v/(2p) ≈ 11 GHz and its harmonics; look at S11 and ILD there. This 1-D model leaves out coupling between the parallel runs, which in a real serpentine shortens the delay.',
  params: { lenIn: 5 },
  elements: [C(0.6, 0.012, { count: 13, pitch: 0.3 }), C(0.62, 0.012, { count: 13, pitch: 0.3 })],
});
/* Backplane channels: card, connector, backplane, connector, card. An approximate representation of a backplane with its
 * discontinuities, painted from reference curves supplied as plots. Single-ended TDRs (one line of a differential pair,
 * Source 2, 30 ps rise, after a 1000 ps ideal 50 Ω port line) digitized to tools/data/backplane-*-se.csv as one-way
 * time from the start of the channel, and painted at their true delay for Dk 3.35 (155 ps/in): 2650 ps is 17.1 in and
 * 3300 ps is 21.3 in. The short profile is channel 2 of the plot set, the long one channel 7. Channel 2's single-ended
 * TDR matches half the differential TDR of channel 1, a channel of the same build, to about 1 Ω.
 * Loss: tools/fit-backplane-loss.js fits Df and the skin-effect loss so the page's insertion loss follows the reference
 * SDD21 of the same channel (tools/data/il_ch*_digitized.csv) up to where its resonances start: RMS 0.5 dB to 11 GHz
 * on channel 2, 0.9 dB to 16 GHz on channel 7. DC resistance comes from the late TDR level: about 51.6 Ω on channel 7
 * (1.5 Ω over 21.3 in), 49.5 Ω on channel 2 (taken as small). The reference TDR already shows that loss, so peel takes
 * the page's share back out of the painted profile; the page's TDR then follows the reference to 0.4 Ω RMS. */
const BP_PS_PER_IN = 1e12 * 0.0254 * Math.sqrt(3.35) / 299792458;
const backplane = (file) => (t) => { const p = readProfile(file); t.set((x) => interp(p.t, p.z, x * BP_PS_PER_IN)); };
example({
  slug: 'backplane-short', order: 42, category: 'Realistic channels', name: 'Backplane: card, connector, backplane, connector, card',
  note: 'An approximate representation of a backplane channel with its discontinuities: a card, a connector, a backplane, a connector and a card, painted at true delay from a single-ended reference TDR. The cards sit near 48 Ω and the backplane near 43.5 Ω; each connector dips, then peaks. Df and skin-effect loss are fitted so the insertion loss follows the reference SDD21 to 11 GHz; above that the reference falls faster, with resonances this 1-D model does not reproduce. The reference TDR already includes the loss, so the painted profile has it taken out: tick Lossless transmission line to see it.',
  params: { lenIn: 17.1, fmaxGHz: 25, Df: 0.026, condLoss: 0.12, rdc: 0.02 },
  paint: backplane('backplane-short-se.csv'), peel: true,
  view: { zMin: 35, zMax: 55 },
});
example({
  slug: 'backplane-long', order: 43, category: 'Realistic channels', name: 'Backplane, longer: card, connector, backplane, connector, card',
  note: 'A second approximate backplane channel, with a longer backplane section: cards near 42 and 44 Ω, a backplane near 43 to 45 Ω, and connectors with a sharper dip and peak, painted at true delay. Its reference loss is lower, so the fitted Df is about half the shorter channel’s; the fit holds to 16 GHz. At the far end the TDR climbs to about 51.5 Ω, not 50: the series resistance of the whole channel adds up. As in the shorter channel, the painted profile has the loss taken out; tick Lossless transmission line to see it.',
  params: { lenIn: 21.3, fmaxGHz: 25, Df: 0.014, condLoss: 0.1, rdc: 0.07 },
  paint: backplane('backplane-long-se.csv'), peel: true,
  view: { zMin: 35, zMax: 55 },
});

/* ---------------- Probing ----------------
 * A GSG probe seen from its calibrated tips, landed on the gold short of a cal substrate or on a 42 Ω microstrip.
 * Contact values: FormFactor's InfinityXT data sheet (INFINITYXT-DS-0820) gives a typical contact resistance
 * < 0.05 Ω on Al pads and < 0.02 Ω on Au pads. 30 mΩ is a fair landing: inside the aluminum figure, a little above
 * the gold one. 2 Ω is an illustrative value for a poor contact; no published typical value was found.
 * A lifted ground tip (an unplanarized probe) leaves the return current one ground, which adds loop inductance.
 * 70 pH is the value a contributor matched to a lifted-ground TDR he measured using a 150 µm GSG probe (the
 * microstrip case below); no published value was found. Published GS and GSG figures are given only for scale:
 * FormFactor reports about four times the common-mode inductance for SG/GS probes as for GSG (InfLayoutRule-AN-1115,
 * p. 2), and the short standard reads 49.8 pH through a Cascade ACP GS probe against 4.8 pH through an ACP40 GSG and
 * 2.4 pH through an HPC GSG ("Probe tip characterization using self-calibration", FH Würzburg-Schweinfurt, 2008,
 * slides 10 and 11). The 1-D model shows only that loop inductance; the odd modes and radiation a lifted ground also
 * causes are out of its reach.
 * Microstrip: probes need the trace on the surface, so a microstrip, not a stripline. Its field is partly in air:
 * Dk is the quasi-static effective value of a 42 Ω microstrip on Dk 3.35 (Hammerstad and Jensen's formulas, MTT-S
 * 1980: W/h = 3.04, eps_eff = 2.71), and Df is scaled by eps_r (eps_eff − 1)/(eps_eff (eps_r − 1)) = 0.90, the share
 * of the loss that falls in the dielectric. The effective permittivity of a real microstrip rises a little with
 * frequency; the examples keep the quasi-static value.
 */
const GND_LIFT = 0.07;   // nH, see above
const onShort = (rSig, lGnd) => ({
  params: { lenIn: 1, lossless: true, condLossless: true, dielLossless: true, extremeZ: true, zRx: 0.001, fmaxGHz: 67, beta: 6 },
  paint: (t) => t.plateau(0.5, 1.0, 0.001, 0),
  elements: [...(lGnd ? [L(0.5, lGnd)] : []), R(0.5, rSig)],
  view: { zMin: 0.0005, zMax: 200, log: true },
});
example({
  slug: 'probe-short-good', order: 50, category: 'Probing', name: 'GSG on cal short: good SIG contact (30 mΩ)',
  note: 'A GSG probe landed on the gold short of a cal substrate, seen from the calibrated tips: a lossless 50 Ω lead, a 30 mΩ signal contact, and the short (a 1 mΩ section into a 1 mΩ Rx). 30 mΩ is a fair landing: FormFactor quotes typically under 20 mΩ on gold pads and under 50 mΩ on aluminum for its InfinityXT probes. On the log axis the TDR falls from 50 Ω to about 30 mΩ and stays there, and |S11| reads about −0.01 dB. Store it with Data → Memory, then open the next two. Uses the experimental impedance range (Settings).',
  ...onShort(0.03, 0),
});
example({
  slug: 'probe-short-bad-sig', order: 51, category: 'Probing', name: 'GSG on cal short: bad SIG contact (2 Ω)',
  note: 'The same short with 2 Ω at the signal tip, an illustrative value for a poor contact. The TDR now settles at 2 Ω, almost two decades above the 30 mΩ landing, and |S11| drops to about −0.7 dB. Resistance in the ground tips would look the same: a one-port sees one current loop and can’t tell where in it the resistance sits. The two grounds are in parallel, so 2 Ω in each adds 1 Ω. Set R to 1 MΩ for a tip that never landed.',
  ...onShort(2, 0),
});
example({
  slug: 'probe-short-bad-gnd', order: 52, category: 'Probing', name: 'GSG on cal short: bad GND contact (G lifted)',
  note: 'One ground tip lifted, as with a probe that is not planarized: the return current takes the other ground alone, adding loop inductance. 70 pH is the value a contributor matched to a lifted-ground TDR he measured using a 150 µm GSG probe; no published value was found. Published GS and GSG figures are given only for scale: about 50 pH for a GS probe on a short standard, 2 to 5 pH for GSG. On a short it hides: |S11| stays at 0 dB and the TDR edge moves by about 3 ps. It shows in the phase of S11, about 20° at 20 GHz and 61° at 67 GHz, which this tool does not plot yet.',
  ...onShort(0.03, GND_LIFT),
});
// The microstrip lines carry modest loss so they are not ideal: 0.2 dB/in of conductor loss at 10 GHz, 0.1 Ω/in at DC,
// and the effective Df. These are the values of the lifted-ground case below, set up by a contributor.
const onMicrostrip = (elements) => ({
  params: { lenIn: 1.5, Dk: 2.7, Df: 0.0036, condLoss: 0.2, rdc: 0.1, lossless: false, condLossless: false, dielLossless: false, fmaxGHz: 67 },
  paint: (t) => t.plateau(0.5, 1.0, 42, 0),
  elements,
  view: { zMin: 36, zMax: 54, log: false },
});
example({
  slug: 'probe-ms-good', order: 53, category: 'Probing', name: 'GSG on 42 Ω microstrip: good SIG contact (30 mΩ)',
  note: 'Two GSG probes on 0.5 in of 42 Ω microstrip, seen from the calibrated tips; the 50 Ω sections stand for the probes. A microstrip, not a stripline: a probe needs the trace on the surface. Its field is partly in air, so Dk is about 2.7, the effective value for 42 Ω on Dk 3.35. Both contacts are 30 mΩ. The lines have some loss (0.2 dB/in at 10 GHz, 0.1 Ω/in at DC), so the TDR creeps up a little: the 42 Ω line reads about 42.7 Ω. Pads and ground vias are left out; add a C chip at the tip to see how a launch pad changes the picture. Store it with Data → Memory before opening the next two.',
  ...onMicrostrip([R(0.5, 0.03), R(1.0, 0.03)]),
});
example({
  slug: 'probe-ms-bad-sig', order: 54, category: 'Probing', name: 'GSG on 42 Ω microstrip: bad SIG contact (2 Ω)',
  note: 'The Tx signal tip lands with 2 Ω. The TDR steps up by 2 Ω at the tip and stays up, so the line reads about 44.6 Ω instead of 42.7 Ω: a bad contact quietly shifts every impedance behind it. |S11| even improves by about 1.5 dB, because the line now looks closer to 50 Ω, so a better return loss is no proof of a good landing. S11 and S22 no longer agree.',
  ...onMicrostrip([R(0.5, 2), R(1.0, 0.03)]),
});
// Set up by a contributor to match a TDR he measured with a lifted ground tip on a 150 µm GSG probe: a peak in the
// middle of the 50 to 42 Ω transition. 70 pH placed 35 mil past the tip reproduces it.
example({
  slug: 'probe-ms-bad-gnd', order: 55, category: 'Probing', name: 'GSG on 42 Ω microstrip: bad GND contact (G lifted)',
  note: 'Set up by a contributor to match a TDR he measured with a lifted ground tip on a 150 µm GSG probe: a peak in the middle of the 50 to 42 Ω transition. Here 70 pH, 35 mil past the tip, reproduces it; no published value for a lifted ground was found. The edge levels off near 47 Ω, peaks at about 48.3 Ω where a good landing already reads 43 Ω, then drops to the line. |S11| is about 0.7 dB worse at 20 GHz and 11 dB worse at 67 GHz. Drag the L chip along the line to see the peak follow it. A real lifted ground also excites unwanted modes and radiates, which this 1-D model leaves out.',
  ...onMicrostrip([L(0.535, 0.07), R(0.5, 0.03), R(1.0, 0.03)]),
});
