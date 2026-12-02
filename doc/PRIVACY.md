# Privacy

What TDR Painter does with your data (nothing), and how to check that for yourself.

TDR Painter has no server side. The page sends nothing anywhere, uses no analytics or cookies, and keeps nothing in
browser storage. A project exists only as the file you save; Open reads a file you pick and validates every value
before using it.

You don't have to take that on trust:

- **The browser enforces it.** `dist/index.html` carries a Content-Security-Policy with `default-src 'none'` and
  `connect-src 'none'`, so the browser refuses any connection the page might attempt. Fonts and the icon are
  embedded, so there are no font or image requests either.
- **You can watch it.** Open the browser's developer tools, Network tab: after the page itself loads, nothing else is
  requested, whatever you paint, save or open.
- **The tests check it.** `npm test` fails if a network or storage API, or any external URL, appears in the build.
  `test/ui_smoke.py` drives the page in Chromium, fails on any request beyond the page file, and confirms the CSP
  blocks a deliberate `fetch`.
- **It works offline.** Download the page from a release (one `.html` file, the same as `dist/index.html`) and open
  it from disk; nothing needs a server.

**About the hosted copy.** The page itself sends nothing, but loading it from
[sparamix.github.io](https://sparamix.github.io/tdr-painter/) is a request to GitHub, and GitHub Pages logs every
visitor's IP address for security purposes, signed in or not
([GitHub Docs](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages#data-collection)).
That log is GitHub's; this project receives nothing from it. If you'd rather not touch GitHub at all, use a copy of
`dist/index.html` from disk.
