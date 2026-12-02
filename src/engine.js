// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Giorgi Maghlakelidze. Part of TDR Painter (Sparamix).
/* TDR Painter engine: impedance profile + lumped elements -> S-parameters -> band-limited TDR.
 * Model: 1-D TEM cascade. Each profile cell is a uniform lossy line of impedance Z_i.
 * Dielectric: Djordjevic-Sarkar (causal). Conductor: Rdc + (1+j)*K*sqrt(f) per unit length. The (1+j) is the
 * surface impedance of a good conductor, resistance = internal reactance (Wheeler, "Formulas for the skin effect",
 * Proc. IRE 1942, eqs. (5)-(7); Pozar, Microwave Engineering 4th ed., eq. (1.114)); K comes from
 * alpha_c = R/(2 Z0) (Pozar eq. (2.85a)). Rdc and the skin term simply add (Johnson and Graham, Advanced Black
 * Magic, eq. [2.51]): exact at DC, about Rdc high above the skin-effect onset. Smooth conductors: no roughness.
 * Per-unit-length R and L scale with Z_i and C scales with 1/Z_i, so gamma is the same in every
 * cell and only reflections change with the painted impedance.
 */
(function (root) {
  'use strict';
  const C0 = 299792458;
  const IN = 0.0254;
  const TWO_PI = 2 * Math.PI;

  // Djordjevic-Sarkar: eps(f) = eps_inf + d_eps/ln(f2/f1) * ln((f2 + jf)/(f1 + jf)) (Djordjevic et al., IEEE Trans.
  // EMC 2001, eq. (5), without its DC-conductivity term), anchored at one (Dk, Df) point at f_ref, as in Hall and
  // Heck, Advanced Signal Integrity, Sec. 6.3.5, and Shlepnev, EPEPS 2015. f1/f2 in Hz; the defaults 1 kHz and
  // 1 THz are scikit-rf's (Djordjevic et al. fitted 1e4 and 1e12 rad/s to FR-4).
  function makeDS(Dk, Df, frefHz, f1, f2) {
    const s = 1 / Math.log(f2 / f1);
    function F(f) {
      const re = 0.5 * Math.log((f2 * f2 + f * f) / (f1 * f1 + f * f));
      const im = Math.atan2(f, f2) - Math.atan2(f, f1);
      return [re * s, im * s];
    }
    if (Df <= 0) return { epsInf: Dk, dEps: 0, eps: () => [Dk, 0] };
    const Fr = F(frefHz);
    const dEps = -Dk * Df / Fr[1];
    const epsInf = Dk - dEps * Fr[0];
    return {
      epsInf, dEps,
      eps(f) { const Ff = F(f); return [epsInf + dEps * Ff[0], dEps * Ff[1]]; } // im <= 0 (loss)
    };
  }

  function csqrt(re, im) {
    const r = Math.hypot(re, im);
    const sr = Math.sqrt(Math.max(0, (r + re) / 2));
    let si = Math.sqrt(Math.max(0, (r - re) / 2));
    if (im < 0) si = -si;
    return [sr, si];
  }

  function besselI0(x) {
    let sum = 1, term = 1;
    const q = x * x / 4;
    for (let k = 1; k < 60; k++) {
      term *= q / (k * k);
      sum += term;
      if (term < 1e-17 * sum) break;
    }
    return sum;
  }

  function nextPow2(n) { let p = 1; while (p < n) p <<= 1; return p; }

  // In-place iterative radix-2 FFT. inverse=true computes the unnormalized inverse.
  function fft(re, im, inverse) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    const sgn = inverse ? 1 : -1;
    for (let len = 2; len <= n; len <<= 1) {
      const ang = sgn * TWO_PI / len;
      const wr = Math.cos(ang), wi = Math.sin(ang);
      const half = len >> 1;
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let k = 0; k < half; k++) {
          const a = i + k, b = a + half;
          const xr = re[b] * cr - im[b] * ci;
          const xi = re[b] * ci + im[b] * cr;
          re[b] = re[a] - xr; im[b] = im[a] - xi;
          re[a] += xr; im[a] += xi;
          const t = cr * wr - ci * wi;
          ci = cr * wi + ci * wr; cr = t;
        }
      }
    }
  }

  /* Derived, frequency-only quantities. Recomputed when line/material/sweep params change. */
  function prepare(P) {
    const fmax = P.fmaxGHz * 1e9;
    // At least P.nf points (1001), more on long lines: the TDR record, 1/df, must span two round trips of the line
    // (with 10 % margin for dispersion), or late reflections wrap around to the start. Up to 10 in this stays 1001.
    const tRT = 2 * P.lenIn * IN * Math.sqrt(1.1 * P.Dk) / C0;
    const nf = Math.max(P.nf, Math.ceil(2 * tRT * fmax / 100) * 100 + 1);
    const df = fmax / (nf - 1);
    const f = new Float64Array(nf);
    for (let k = 0; k < nf; k++) f[k] = k * df;
    const Dk = P.Dk;
    // lossless (both) or each part on its own
    const noDiel = !!(P.lossless || P.dielLossless), noCond = !!(P.lossless || P.condLossless);
    const ds = makeDS(Dk, noDiel ? 0 : P.Df, P.frefGHz * 1e9, P.dsLowHz, P.dsHighHz);
    const sqDk = Math.sqrt(Dk);
    const Lu = sqDk / C0;                     // H/m per ohm
    // conductor: alpha_c [Np/m] at fc for the nominal line -> normalized surface impedance coefficient
    // An entered 0.400 dB/in gives 0.398 dB/in with Rdc = 0: the internal reactance raises Zc slightly. Expected.
    const alphaC = noCond ? 0 : (P.condLoss / 8.685889638) / IN;        // Np/m at condRef
    const kc = 2 * alphaC / Math.sqrt(P.condRefGHz * 1e9);              // per ohm, * sqrt(f)
    const rdcN = noCond ? 0 : (P.rdc / IN) / P.z0;                       // per ohm
    const gRe = new Float64Array(nf), gIm = new Float64Array(nf);        // gamma (1/m)
    const zRe = new Float64Array(nf), zIm = new Float64Array(nf);        // zeta: Zc / Z_nominal
    const epsRe = new Float64Array(nf), epsIm = new Float64Array(nf);
    for (let k = 0; k < nf; k++) {
      const fk = f[k];
      const e = ds.eps(fk);
      epsRe[k] = e[0]; epsIm[k] = e[1];
      if (k === 0) { gRe[k] = 0; gIm[k] = 0; zRe[k] = 1; zIm[k] = 0; continue; }
      const w = TWO_PI * fk;
      const sq = Math.sqrt(fk);
      // series z per ohm: jwLu + rdcN + (1+j) kc sqrt(f)
      const sr = rdcN + kc * sq, si = w * Lu + kc * sq;
      // shunt y per ohm: jw eps / (c sqrt(Dk))
      const yr = -w * e[1] / (C0 * sqDk), yi = w * e[0] / (C0 * sqDk);
      const pr = sr * yr - si * yi, pi = sr * yi + si * yr;
      const g = csqrt(pr, pi);
      gRe[k] = g[0]; gIm[k] = g[1];
      const yy = yr * yr + yi * yi;
      const qr = (sr * yr + si * yi) / yy, qi = (si * yr - sr * yi) / yy;
      const z = csqrt(qr, qi);
      zRe[k] = z[0]; zIm[k] = z[1];
    }
    // Kaiser half-window over [0, fmax], centered on DC (as a symmetric 2N-1 Kaiser window):
    // w = I0(beta sqrt(1 - x^2)) / I0(beta) (Kaiser and Schafer, IEEE Trans. ASSP 1980, eq. (1), where the
    // parameter is called alpha; SciPy's signal.windows.kaiser states it the same way)
    const win = new Float64Array(nf);
    const beta = P.beta, i0b = besselI0(beta);
    for (let k = 0; k < nf; k++) {
      const x = f[k] / fmax;
      win[k] = besselI0(beta * Math.sqrt(Math.max(0, 1 - x * x))) / i0b;
    }
    const M = nextPow2(nf * 8);
    const dt = 1 / (M * df);
    const t0 = Math.round(8 / fmax / dt) * dt; // shift so the zero-phase kernel does not wrap; whole samples, so t = 0 is a sample
    const vRef = C0 / sqDk;
    return {
      P, nf, f, df, fmax, ds, gRe, gIm, zRe, zIm, epsRe, epsIm, win, M, dt, t0,
      vRef, rdcN, kc, Lu,
      lenM: P.lenIn * IN,
      buf: { re: new Float64Array(M), im: new Float64Array(M) },
    };
  }

  /* Build the ordered cascade: runs of equal-Z cells and lumped elements (expanded by count/pitch). */
  /** The least loss a resistive pad matched at both ends can have between z1 and z2 (a minimum-loss L pad); 0 dB when
   *  they are equal. Johnson and Graham, Advanced Black Magic, Table 5.6 (the pad); Reference Data for Engineers,
   *  9th ed., ch. 11, p. 11-3 (the dB formula). The T pad below follows from the image-parameter relations
   *  (Pozar, Sec. 8.2). */
  function padMinLoss(z1, z2) {
    const r = Math.max(z1, z2) / Math.min(z1, z2);
    return 20 * Math.log10(Math.sqrt(r) + Math.sqrt(r - 1));
  }
  /** Resistive T pad with image impedances z1 (Tx side) and z2 (Rx side) and loss dB (raised to the minimum
   *  if needed): series r1, shunt r3, series r2. With K = 10^(dB/10):
   *  r3 = 2 sqrt(K z1 z2) / (K - 1), r1 = z1 (K + 1) / (K - 1) - r3, r2 = z2 (K + 1) / (K - 1) - r3. */
  function padResistors(z1, z2, dB) {
    const a = Math.max(dB, padMinLoss(z1, z2), 1e-6);
    const K = Math.pow(10, a / 10);
    const r3 = 2 * Math.sqrt(K * z1 * z2) / (K - 1);
    return { r1: Math.max(0, z1 * (K + 1) / (K - 1) - r3), r2: Math.max(0, z2 * (K + 1) / (K - 1) - r3), r3, dB: a };
  }
  /** Where one stub alone takes 3 dB out of S21: the stub across a line matched to z0 on both sides, without loss.
   *  A shunt admittance Y there gives S21 = 2/(2 + Y z0) (the shunt-element ABCD matrix [1 0; Y 1], Pozar Sec. 4.4,
   *  through the ABCD-to-S conversion used in solve()), so a susceptance B costs 3 dB where |B| z0/2 = 1.
   *  Open stub, B = tan(βℓ)/Zs (Pozar eq. (2.46c)): tan(βℓ) = 2 Zs/z0, and the stub takes more above that, up to
   *  the quarter-wave notch. Shorted stub, B = −cot(βℓ)/Zs (eq. (2.45c)): tan(βℓ) = z0/(2 Zs), and it takes more
   *  below that, down to the short at DC. βℓ = 2π f ℓ/v. Derived here, not quoted; the tests check it against
   *  solve(). Returns Hz. With loss, or with anything but z0 on either side of the stub, it is approximate. */
  function stub3dBHz(stubZ, z0, lenM, v, short) {
    return Math.atan(short ? z0 / (2 * stubZ) : 2 * stubZ / z0) * v / (2 * Math.PI * lenM);
  }
  function buildCascade(prof, elems, P) {
    const ns = prof.length;
    const dx = P.lenIn / ns;
    const ins = [];
    for (const e of elems) {
      if (e.enabled === false) continue;   // switched off in the editor: kept in the project, left out of the circuit
      const n = Math.max(1, e.count | 0);
      for (let i = 0; i < n; i++) {
        const x = e.x + i * (e.pitch || 0);
        if (x < -1e-9 || x > P.lenIn + 1e-9) continue;
        const b = Math.min(ns, Math.max(0, Math.round(x / dx)));
        ins.push({ b, e, ord: e.id * 1000 + i });
      }
    }
    ins.sort((a, b) => a.b - b.b || a.ord - b.ord);
    const items = [];
    let ii = 0;
    let i = 0;
    const q = (z) => z >= 1 ? Math.round(z * 1000) / 1000 : +z.toPrecision(4);   // as project.js quantZ
    while (i <= ns) {
      while (ii < ins.length && ins[ii].b === i) { items.push({ kind: 'el', e: ins[ii].e }); ii++; }
      if (i === ns) break;
      // extend run until Z changes or the next insertion boundary
      const nextB = ii < ins.length ? ins[ii].b : ns;
      const z = q(prof[i]);
      let j = i + 1;
      while (j < nextB && q(prof[j]) === z) j++;
      items.push({ kind: 'line', Z: z, m: j - i });
      i = j;
    }
    const ms = [...new Set(items.filter(t => t.kind === 'line').map(t => t.m))];
    const mIndex = new Map(ms.map((m, k) => [m, k]));
    for (const t of items) if (t.kind === 'line') t.mi = mIndex.get(t.m);
    const stubs = [];
    const stubKey = new Map();
    for (const t of items) if (t.kind === 'el' && t.e.type === 'stub') {
      const short = t.e.end === 'short';
      const key = t.e.stubZ + '|' + t.e.stubLen + '|' + (short ? 's' : 'o');
      if (!stubKey.has(key)) { stubKey.set(key, stubs.length); stubs.push({ Z: t.e.stubZ, lenM: t.e.stubLen * 1e-3 * IN, short }); }
      t.si = stubKey.get(key);
    }
    for (const t of items) if (t.kind === 'el' && t.e.type === 'pad') t.pad = padResistors(t.e.zIn, t.e.zOut, t.e.value);
    return { items, ms, stubs, dxM: dx * IN };
  }

  /* S-parameters for the cascade at every frequency. */
  function solve(prep, casc) {
    const { nf, f, gRe, gIm, zRe, zIm, rdcN } = prep;
    const P = prep.P;
    const Z1 = P.zTx, Z2 = P.zRx;
    const out = {
      s11r: new Float64Array(nf), s11i: new Float64Array(nf),
      s21r: new Float64Array(nf), s21i: new Float64Array(nf),
      s22r: new Float64Array(nf), s22i: new Float64Array(nf),
    };
    const nm = casc.ms.length;
    const chR = new Float64Array(nm), chI = new Float64Array(nm), shR = new Float64Array(nm), shI = new Float64Array(nm);
    const nst = casc.stubs.length;
    const syR = new Float64Array(nst), syI = new Float64Array(nst);
    const items = casc.items;
    const dxM = casc.dxM;
    const sq12 = Math.sqrt(Z1 * Z2);
    for (let k = 0; k < nf; k++) {
      const w = TWO_PI * f[k];
      const dc = k === 0;
      if (!dc) {
        for (let q = 0; q < nm; q++) {
          const len = casc.ms[q] * dxM;
          const a = gRe[k] * len, b = gIm[k] * len;
          const ea = Math.exp(a), eb = 1 / ea;
          const cha = 0.5 * (ea + eb), sha = 0.5 * (ea - eb);
          const cb = Math.cos(b), sb = Math.sin(b);
          chR[q] = cha * cb; chI[q] = sha * sb;
          shR[q] = sha * cb; shI[q] = cha * sb;
        }
        for (let q = 0; q < nst; q++) {
          // open stub: Y = tanh(gamma l) / (Zs * zeta); shorted stub: Y = 1 / (Zs * zeta * tanh(gamma l))
          const len = casc.stubs[q].lenM;
          const a = gRe[k] * len, b = gIm[k] * len;
          const ea = Math.exp(a), eb = 1 / ea;
          const cha = 0.5 * (ea + eb), sha = 0.5 * (ea - eb);
          const cb = Math.cos(b), sb = Math.sin(b);
          const cr = cha * cb, ci = sha * sb, sr = sha * cb, si = cha * sb;
          const den = cr * cr + ci * ci;
          const tr = (sr * cr + si * ci) / den, ti = (si * cr - sr * ci) / den;
          const Zr = casc.stubs[q].Z * zRe[k], Zi = casc.stubs[q].Z * zIm[k];
          if (casc.stubs[q].short) {
            // Y = 1 / (Z tanh)
            const pr = Zr * tr - Zi * ti, pi = Zr * ti + Zi * tr;
            const d3 = pr * pr + pi * pi;
            syR[q] = pr / d3; syI[q] = -pi / d3;
          } else {
            const d2 = Zr * Zr + Zi * Zi;
            syR[q] = (tr * Zr + ti * Zi) / d2; syI[q] = (ti * Zr - tr * Zi) / d2;
          }
        }
      } else {
        // DC: an open stub is open; a shorted stub is its own DC resistance to ground (lossless: a dead short)
        for (let q = 0; q < nst; q++) {
          const st = casc.stubs[q];
          syR[q] = st.short ? 1 / Math.max(st.Z * rdcN * st.lenM, 1e-15) : 0; syI[q] = 0;
        }
      }
      // accumulated ABCD
      let ar = 1, ai = 0, br = 0, bi = 0, cr = 0, ci = 0, dr = 1, di = 0;
      for (let t = 0; t < items.length; t++) {
        const it = items[t];
        if (it.kind === 'line') {
          if (dc) {
            const R = it.Z * rdcN * it.m * dxM; // series Rdc
            br += ar * R; bi += ai * R; dr += cr * R; di += ci * R;
            continue;
          }
          const q = it.mi;
          const Ar = chR[q], Ai = chI[q];
          const Zcr = it.Z * zRe[k], Zci = it.Z * zIm[k];
          const Br = Zcr * shR[q] - Zci * shI[q], Bi = Zcr * shI[q] + Zci * shR[q];
          const zz = Zcr * Zcr + Zci * Zci;
          const Cr = (shR[q] * Zcr + shI[q] * Zci) / zz, Ci = (shI[q] * Zcr - shR[q] * Zci) / zz;
          // [a b; c d] * [A B; C A]
          const nar = ar * Ar - ai * Ai + br * Cr - bi * Ci;
          const nai = ar * Ai + ai * Ar + br * Ci + bi * Cr;
          const nbr = ar * Br - ai * Bi + br * Ar - bi * Ai;
          const nbi = ar * Bi + ai * Br + br * Ai + bi * Ar;
          const ncr = cr * Ar - ci * Ai + dr * Cr - di * Ci;
          const nci = cr * Ai + ci * Ar + dr * Ci + di * Cr;
          const ndr = cr * Br - ci * Bi + dr * Ar - di * Ai;
          const ndi = cr * Bi + ci * Br + dr * Ai + di * Ar;
          ar = nar; ai = nai; br = nbr; bi = nbi; cr = ncr; ci = nci; dr = ndr; di = ndi;
        } else {
          const e = it.e;
          if (e.type === 'pad') {
            // resistive T pad: series r1, shunt 1/r3, series r2 (frequency independent, so DC too)
            const p = it.pad, g = 1 / p.r3;
            br += ar * p.r1; bi += ai * p.r1; dr += cr * p.r1; di += ci * p.r1;
            ar += br * g; ai += bi * g; cr += dr * g; ci += di * g;
            br += ar * p.r2; bi += ai * p.r2; dr += cr * p.r2; di += ci * p.r2;
            continue;
          }
          let sZr = 0, sZi = 0, sYr = 0, sYi = 0, series = false;
          if (e.type === 'R') { series = true; sZr = e.value; }
          else if (e.type === 'L') { series = true; sZi = w * e.value * 1e-9; }
          else if (e.type === 'C') { sYi = w * e.value * 1e-12; }
          else if (e.type === 'stub') { sYr = syR[it.si]; sYi = syI[it.si]; }
          if (series) {
            // [a b; c d] * [1 Z; 0 1] -> b += a Z, d += c Z
            br += ar * sZr - ai * sZi; bi += ar * sZi + ai * sZr;
            dr += cr * sZr - ci * sZi; di += cr * sZi + ci * sZr;
          } else {
            // [a b; c d] * [1 0; Y 1] -> a += b Y, c += d Y
            ar += br * sYr - bi * sYi; ai += br * sYi + bi * sYr;
            cr += dr * sYr - di * sYi; ci += dr * sYi + di * sYr;
          }
        }
      }
      // ABCD -> S with real reference impedances Z1 (port 1) and Z2 (port 2): Frickey, IEEE Trans. MTT 1994,
      // Table III; Pupalaikis, S-Parameters for Signal Integrity, Table 3.6 agrees (its B and C carry the opposite
      // sign, from its ABCD definition)
      const Dr = ar * Z2 + br + cr * Z1 * Z2 + dr * Z1;
      const Di = ai * Z2 + bi + ci * Z1 * Z2 + di * Z1;
      const den = Dr * Dr + Di * Di;
      const n11r = ar * Z2 + br - cr * Z1 * Z2 - dr * Z1;
      const n11i = ai * Z2 + bi - ci * Z1 * Z2 - di * Z1;
      out.s11r[k] = (n11r * Dr + n11i * Di) / den; out.s11i[k] = (n11i * Dr - n11r * Di) / den;
      const n22r = -ar * Z2 + br - cr * Z1 * Z2 + dr * Z1;
      const n22i = -ai * Z2 + bi - ci * Z1 * Z2 + di * Z1;
      out.s22r[k] = (n22r * Dr + n22i * Di) / den; out.s22i[k] = (n22i * Dr - n22r * Di) / den;
      out.s21r[k] = 2 * sq12 * Dr / den; out.s21i[k] = -2 * sq12 * Di / den;
    }
    return out;
  }

  /* Band-limited TDR step response (rho) from S11 via Kaiser-windowed inverse FFT. */
  function tdr(prep, sr, si, tMaxRT) {
    const { nf, f, win, M, dt, t0 } = prep;
    const re = prep.buf.re, im = prep.buf.im;
    re.fill(0); im.fill(0);
    for (let k = 0; k < nf; k++) {
      const ph = -TWO_PI * f[k] * t0;
      const c = Math.cos(ph), s = Math.sin(ph);
      const xr = (sr[k] * c - si[k] * s) * win[k];
      const xi = (sr[k] * s + si[k] * c) * win[k];
      re[k] = xr; im[k] = k === 0 ? 0 : xi;
      if (k > 0) { re[M - k] = xr; im[M - k] = -xi; }
    }
    fft(re, im, true);
    const n0 = Math.round(t0 / dt);
    const nOut = Math.min(M - 1, n0 + Math.ceil(tMaxRT / dt) + 1);
    const t = new Float64Array(nOut), rho = new Float64Array(nOut);
    // Step = running integral of the impulse response, by the trapezoid rule (as scikit-rf's step_response).
    // A plain running sum would place every edge half a sample (dt/2) early.
    let acc = 0;
    const y0 = re[0] / M;
    for (let n = 0; n < nOut; n++) {
      const yn = re[n] / M;
      acc += yn;
      t[n] = n * dt - t0;
      rho[n] = acc - 0.5 * (y0 + yn);
    }
    return { t, rho };
  }

  /* 10-90 % rise time of the windowed step (S11 = 1). */
  function riseTime(prep) {
    const one = new Float64Array(prep.nf).fill(1), zero = new Float64Array(prep.nf);
    const r = tdr(prep, one, zero, 20 / prep.fmax);
    let t10 = NaN, t90 = NaN;
    for (let n = 1; n < r.rho.length; n++) {
      if (isNaN(t10) && r.rho[n] >= 0.1) t10 = r.t[n - 1] + (0.1 - r.rho[n - 1]) / (r.rho[n] - r.rho[n - 1]) * (r.t[n] - r.t[n - 1]);
      if (isNaN(t90) && r.rho[n] >= 0.9) { t90 = r.t[n - 1] + (0.9 - r.rho[n - 1]) / (r.rho[n] - r.rho[n - 1]) * (r.t[n] - r.t[n - 1]); break; }
    }
    return t90 - t10;
  }

  /* Fitted insertion loss and ILD as OIF-CEI-04.0 defines them (Sec. 12.2.1.1, eqs. (12-1) to (12-3); Sec. 10.2.6.4,
     eq. (10-3)). ilDb is the insertion loss IL = -dB(S21), a positive number. IL_fitted(f) = a0 + a1 sqrt(f) + a2 f
     + a4 f^2 (f in GHz) is a least-squares fit in which every row is weighted by |S21| = 10^(-IL/20), so a deep notch
     counts little, over the sweep points from fminHz (0.05 GHz, OIF Table 10-4) up to f_max. ILD = IL - IL_fitted:
     positive means more loss than the fit. Unlike OIF the coefficients are not bounded, and the fit ends at f_max
     rather than at a baud rate. Points below fminHz get NaN. */
  function ildFit(f, ilDb, fminHz = 0.05e9) {
    const n = f.length, lo = fminHz * (1 - 1e-9);
    const A = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]], b = [0, 0, 0, 0];
    const basis = (x) => [1, Math.sqrt(x), x, x * x];
    for (let k = 0; k < n; k++) {
      if (f[k] < lo) continue;
      const x = f[k] / 1e9, v = basis(x), w = Math.pow(10, -ilDb[k] / 10); // |S21|^2 in the normal equations
      for (let i = 0; i < 4; i++) { b[i] += w * v[i] * ilDb[k]; for (let j = 0; j < 4; j++) A[i][j] += w * v[i] * v[j]; }
    }
    // Gaussian elimination with partial pivoting
    for (let c = 0; c < 4; c++) {
      let p = c;
      for (let r = c + 1; r < 4; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
      [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
      for (let r = c + 1; r < 4; r++) {
        const m = A[r][c] / A[c][c];
        for (let j = c; j < 4; j++) A[r][j] -= m * A[c][j];
        b[r] -= m * b[c];
      }
    }
    const a = [0, 0, 0, 0];
    for (let c = 3; c >= 0; c--) { let s = b[c]; for (let j = c + 1; j < 4; j++) s -= A[c][j] * a[j]; a[c] = s / A[c][c]; }
    const fit = new Float64Array(n), ild = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      if (f[k] < lo) { fit[k] = NaN; ild[k] = NaN; continue; }
      const v = basis(f[k] / 1e9);
      fit[k] = a[0] * v[0] + a[1] * v[1] + a[2] * v[2] + a[3] * v[3];
      ild[k] = ilDb[k] - fit[k];
    }
    return { a, fit, ild };
  }

  /* Equivalent lumped L or C of painted excursions: the TDR area method of Dascher (HP Journal, Apr. 1996),
     L = 2·Z0·∫ρ dt and C = −(2/Z0)·∫ρ dt over round-trip time. The area is computed from the painted profile:
     to first order in frequency the cells' series L and shunt C add, so a cell of impedance Z and one-way delay
     dτ adds dτ·(Z² − Z0²)/(2·Z0·Z) = 2dτ·ρ/(1 − ρ²) to the area of the true step response. Exact on a lossless
     line; integrating ρ alone would read low by 1 − ρ² (5 % at 80 Ω). */
  function excursions(prof, P, thresh) {
    const ns = prof.length, z0 = P.z0;
    const tauSeg = (P.lenIn * IN / ns) * Math.sqrt(P.Dk) / C0; // one-way delay per cell
    const out = [];
    let i = 0;
    while (i < ns) {
      if (Math.abs(prof[i] - z0) <= thresh) { i++; continue; }
      const sign = Math.sign(prof[i] - z0);
      let j = i, area = 0, peak = 0, sumZ = 0;
      while (j < ns && Math.abs(prof[j] - z0) > thresh && Math.sign(prof[j] - z0) === sign) {
        const rho = (prof[j] - z0) / (prof[j] + z0);
        area += rho / (1 - rho * rho) * 2 * tauSeg; // this cell's share of the true TDR's ∫ρ dt (round-trip time)
        if (Math.abs(prof[j] - z0) > Math.abs(peak - z0) || peak === 0) peak = prof[j];
        sumZ += prof[j];
        j++;
      }
      out.push({
        i0: i, i1: j, sign, peak, avgZ: sumZ / (j - i),
        delay: (j - i) * tauSeg,
        L: area > 0 ? 2 * z0 * area : 0,          // H
        C: area < 0 ? -2 * area / z0 : 0,         // F
      });
      i = j;
    }
    return out;
  }

  const api = { C0, IN, makeDS, prepare, buildCascade, solve, tdr, riseTime, ildFit, excursions, fft, besselI0, padMinLoss, padResistors, stub3dBHz };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TDREngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
