# Develop

How to build and test TDR Painter, and where things are. For what to contribute and how to submit an example, see
[CONTRIBUTING.md](../CONTRIBUTING.md).

The page has no dependencies: Node 20.12 or later builds and tests it. The browser test and the validation suite are
optional and need Python.

```sh
npm run build                    # src/ + fonts/ -> dist/index.html and dist/tdr-painter.artifact.html
npm test                         # build, engine, .tdrp container, examples and privacy checks (Node 20.12+, no dependencies)
python test/ui_smoke.py          # optional: drives the page in Chromium (needs Playwright)
python test/skrf_crosscheck.py   # optional: quick cross-check against scikit-rf
npm run validate                 # optional: the validation suite and report (pip install -r validation/requirements.txt)
```

| Path | What it is |
|---|---|
| `src/engine.js` | Physics: dielectric model, cascade, S-parameters, TDR, ILD fit |
| `src/project.js` | Project format: defaults, limits and the validating parser, shared with the tests |
| `src/tdrp.js` | `.tdrp` container: ZIP writer and reader with CRC-32 checks, per APPNOTE.TXT ([27] in [How it works](HOW_IT_WORKS.md#references)) |
| `src/page.html` | UI; the `/*…*/` placeholders are replaced by the modules and examples at build time |
| `src/favicon.svg` | Browser-tab icon, embedded in `dist/index.html` as a base64 `data:` URI |
| `build.js` | Produces the two single-file builds in `dist/` |
| `examples/`, `tools/make-examples.js` | Built-in example projects and the script that generates them |
| `fonts/` | Self-hosted Archivo, Instrument Sans and JetBrains Mono, with their licenses |
| `test/` | Engine, container, example and privacy tests, scikit-rf cross-check, browser smoke test |
| `validation/` | Verification against scikit-rf, textbook results and published data, with its report |
| `doc/` | Icons, light and dark screenshots, the [project file format](FILE_FORMAT.md), [how it works](HOW_IT_WORKS.md), [privacy](PRIVACY.md) and the [sources](SOURCES.md) behind the model |

`dist/` is committed, and CI fails if it differs from a fresh build, so run `npm run build` (or `npm test`, which
builds first) before you commit. The page must stay offline and dependency-free: no network requests, no browser
storage, no external scripts or fonts; `test/privacy.test.js` enforces it.


## Versions and releases

Not every commit is a release. A change is described in [`CHANGELOG.md`](../CHANGELOG.md) under `## Unreleased` and
waits there; the version number moves only when a release is made.

To release:

1. Rename `## Unreleased` in the changelog to `## X.Y.Z (date)`.
2. Set the version in `package.json`, `CITATION.cff` (with `date-released`), the README's Citing line and the
   example in `doc/FILE_FORMAT.md`.
3. Run `node tools/make-examples.js` and `npm test`, commit, and tag the commit `vX.Y.Z`.
4. Push the branch and the tag.

The tag does the rest: [`.github/workflows/release.yml`](../.github/workflows/release.yml) builds and tests the
tagged commit and publishes a GitHub Release, with the changelog section as its notes and the page attached as
`tdr-painter-X.Y.Z.html`. The notes can be edited on GitHub afterwards; a rerun replaces the file and leaves them
alone. For a tag that is already on GitHub, run the workflow by hand: Actions, "release", Run workflow, and give
the tag. GitHub starts nothing when more than three tags arrive in one push, so push releases one at a time.
