// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Giorgi Maghlakelidze. Part of TDR Painter (Sparamix).
// Static privacy check of the built pages. Fails if the shipped code could talk to a server or keep data
// in the browser. Run after `npm run build` (npm test does both).
'use strict';
const fs = require('fs');
const path = require('path');

const dist = path.join(__dirname, '..', 'dist');
let fails = 0;
const check = (name, ok, detail) => {
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + detail : ''}`);
};

// Network and storage APIs the page must never use.
const FORBIDDEN = [
  /\bfetch\s*\(/, /XMLHttpRequest/, /\bWebSocket\b/, /\bEventSource\b/, /sendBeacon/, /RTCPeerConnection/,
  /\blocalStorage\b/, /\bsessionStorage\b/, /\bindexedDB\b/, /document\.cookie/, /\bcaches\b\./,
  /serviceWorker/, /\bimportScripts\b/, /<iframe/i, /<form\b/i, /\bnew\s+Image\s*\(/, /\bwindow\.open\s*\(/,
];

const URL_RE = /(?:https?:)?\/\/[a-z0-9.-]+\.[a-z]{2,}[^\s"')<>]*/gi;

for (const file of ['index.html', 'tdr-painter.artifact.html']) {
  const html = fs.readFileSync(path.join(dist, file), 'utf8');
  for (const re of FORBIDDEN) check(`${file}: no ${re.source}`, !re.test(html));
  const urls = html.match(URL_RE) || [];
  check(`${file}: no external URLs`, urls.length === 0, urls.slice(0, 5).join(' '));
  check(`${file}: no external src/href`, !/\b(?:src|href)\s*=\s*["']?(?!data:|#|blob:)[a-z]+:/i.test(html));
}

const standalone = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
const csp = (standalone.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/) || [])[1] || '';
const headEnd = standalone.indexOf('</head>');
check('index.html: CSP meta is inside <head>', csp && standalone.indexOf('Content-Security-Policy') < headEnd);
for (const d of ["default-src 'none'", "connect-src 'none'", "form-action 'none'", "base-uri 'none'"])
  check(`index.html: CSP has ${d}`, csp.includes(d));
check("index.html: CSP allows nothing remote", !/https?:|\*/.test(csp), csp);

// The favicon is base64, so the scan above cannot see into it: decode it and check it here. It must be the SVG in
// src/favicon.svg, complete (a raw '#' in a data: URI once cut it off at the first colour, and no browser showed it),
// and it must not be able to load anything. Its xmlns is a name, never fetched; no other URL may appear.
const icons = standalone.match(/<link rel="icon"[^>]*>/g) || [];
check('index.html: one favicon link, inside <head>', icons.length === 1 && standalone.indexOf(icons[0]) < headEnd, `${icons.length} found`);
const iconHref = ((icons[0] || '').match(/href="([^"]*)"/) || [])[1] || '';
check('index.html: favicon is a base64 SVG data: URI', /^data:image\/svg\+xml;base64,[A-Za-z0-9+/]+=*$/.test(iconHref), iconHref.slice(0, 40));
const iconSvg = Buffer.from(iconHref.split(',')[1] || '', 'base64').toString('utf8');
const iconSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'favicon.svg'), 'utf8').trim();
check('index.html: favicon decodes to src/favicon.svg, whole', iconSvg === iconSrc && /^<svg[\s>]/.test(iconSvg) && iconSvg.endsWith('</svg>'));
const open = (iconSvg.replace(/<!--[\s\S]*?-->/g, '').match(/<[a-z][^>]*[^/]>|<[a-z]>/gi) || []).length;
const close = (iconSvg.match(/<\/[a-z]+>/gi) || []).length;
check('favicon: every element is closed', open === close && open > 0, `${open} opened, ${close} closed`);
check('favicon: nothing that could load or run', !/<script|<image|<use|<foreignObject|<a[\s>]|href|url\(|@import|\bon[a-z]+\s*=/i.test(iconSvg));
const iconUrls = (iconSvg.match(URL_RE) || []).filter(u => u !== 'http://www.w3.org/2000/svg');
check('favicon: no URL but the SVG namespace name', iconUrls.length === 0, iconUrls.slice(0, 3).join(' '));

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exit(fails ? 1 : 0);
