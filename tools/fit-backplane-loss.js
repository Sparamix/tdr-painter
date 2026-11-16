#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Giorgi Maghlakelidze. Part of TDR Painter (Sparamix).
// Fits the loss of the two backplane examples to the measured insertion loss of the same channels.
// Reads examples/42-backplane-short.json and 43-backplane-long.json (run tools/make-examples.js first) and
// tools/data/il_ch2_digitized.csv and il_ch7_digitized.csv (|SDD21| in dB, digitized from the channels' plot).
// For each, it finds the Df and skin-effect loss, on the page's slider steps, that bring the page's insertion loss
// closest (least squares in dB) to the measured one from 1 GHz up to where the measured curve's resonances start.
// The painted profile, DC resistance and everything else stay as the example has them. Prints the result; copy it
// into tools/make-examples.js by hand.
'use strict';
const fs = require('fs');
const path = require('path');
const E = require('../src/engine.js');
const PJ = require('../src/project.js');

const CASES = [
  { example: '42-backplane-short.json', il: 'il_ch2_digitized.csv', fLo: 1, fHi: 11 },
  { example: '43-backplane-long.json', il: 'il_ch7_digitized.csv', fLo: 1, fHi: 16 },
];
const DF_STEP = 0.0005, CL_STEP = 0.01;   // the page's slider steps

function readIL(name) {
  const rows = fs.readFileSync(path.join(__dirname, 'data', name), 'utf8').trim().split('\n').slice(1).map((l) => l.split(',').map(Number));
  return { f: rows.map((r) => r[0]), il: rows.map((r) => -r[1]) };   // loss in dB, positive
}
/** The page's insertion loss in dB at each frequency in GHz, interpolated on its own sweep. */
function pageIL(o, P, fGHz) {
  const prep = E.prepare(P);
  const s = E.solve(prep, E.buildCascade(o.prof, o.elements, P));
  const il = (k) => -10 * Math.log10(s.s21r[k] ** 2 + s.s21i[k] ** 2);
  return fGHz.map((g) => {
    const u = g * 1e9 / prep.df, k = Math.floor(u), w = u - k;
    return il(k) * (1 - w) + il(k + 1) * w;
  });
}
const rms = (a, b) => Math.sqrt(a.reduce((s, v, i) => s + (v - b[i]) ** 2, 0) / a.length);

for (const c of CASES) {
  const o = PJ.parse(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'examples', c.example), 'utf8')), 500);
  const m = readIL(c.il);
  const keep = m.f.map((f, i) => (f >= c.fLo && f <= c.fHi ? i : -1)).filter((i) => i >= 0);
  const f = keep.map((i) => m.f[i]), ref = keep.map((i) => m.il[i]);
  const run = (Df, condLoss) => pageIL(o, { ...o.P, Df, condLoss }, f);
  // In dB the loss is close to linear in Df and condLoss, so a first linear least-squares step gets close ...
  const b0 = run(0.01, 0.1), gD = run(0.02, 0.1).map((v, i) => (v - b0[i]) / 0.01), gC = run(0.01, 0.2).map((v, i) => (v - b0[i]) / 0.1);
  const r = ref.map((v, i) => v - b0[i]);
  const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
  const A = dot(gD, gD), B = dot(gD, gC), C = dot(gC, gC), p = dot(gD, r), q = dot(gC, r), det = A * C - B * B;
  let Df = 0.01 + (C * p - B * q) / det, cl = 0.1 + (A * q - B * p) / det;
  Df = Math.min(0.03, Math.max(0, Math.round(Df / DF_STEP) * DF_STEP));
  cl = Math.min(2, Math.max(0, Math.round(cl / CL_STEP) * CL_STEP));
  // ... and a search on the slider steps around it finishes the job, moving until the best is inside the window.
  let best = { e: Infinity, Df, condLoss: cl }, moved = true;
  while (moved) {
    const c0 = best;
    for (let i = -3; i <= 3; i++) for (let j = -4; j <= 4; j++) {
      const d = +(c0.Df + i * DF_STEP).toFixed(4), k = +(c0.condLoss + j * CL_STEP).toFixed(2);
      if (d < 0 || d > 0.03 || k < 0) continue;
      const e = rms(run(d, k), ref);
      if (e < best.e) best = { e, Df: d, condLoss: k };
    }
    moved = best.Df !== c0.Df || best.condLoss !== c0.condLoss;
  }
  const at = [5, 10, c.fHi].map((g) => {
    const i = f.reduce((bi, v, ii) => (Math.abs(v - g) < Math.abs(f[bi] - g) ? ii : bi), 0);
    return `${g} GHz ${run(best.Df, best.condLoss)[i].toFixed(1)} vs ${ref[i].toFixed(1)} dB`;
  });
  console.log(`${c.example}: Df ${best.Df}, condLoss ${best.condLoss} dB/in; RMS ${best.e.toFixed(2)} dB over ${c.fLo} to ${c.fHi} GHz (${f.length} points); ${at.join(', ')}`);
}
