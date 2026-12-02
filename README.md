<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="doc/icon-dark.png">
    <img src="doc/icon.png" alt="TDR Painter" width="150" height="150">
  </picture>
</p>

<h1 align="center">TDR Painter</h1>

<p align="center">
  <a href="https://github.com/Sparamix/tdr-painter/releases"><img src="https://img.shields.io/github/v/release/Sparamix/tdr-painter?label=release" alt="release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--or--later-blue" alt="license"></a>
  <a href="https://github.com/Sparamix/tdr-painter/actions/workflows/test.yml"><img src="https://github.com/Sparamix/tdr-painter/actions/workflows/test.yml/badge.svg" alt="tests"></a>
  <a href="https://sparamix.github.io/tdr-painter/"><img src="https://img.shields.io/badge/open-in%20your%20browser-000046" alt="open in your browser"></a>
</p>

<p align="center">
  <em>21 examples · 178/178 validation checks pass · one HTML file, no install · nothing leaves your browser · GPL-3.0</em>
</p>

**Paint a TDR impedance profile, drop in parasitics, and watch S11, S21, ILD and the power balance respond.**
A teaching tool for signal and power integrity: it shows how the shapes you see on a TDR become return loss and
insertion loss, and where that picture stops being enough.

**[Open TDR Painter](https://sparamix.github.io/tdr-painter/)** in your browser, or [run it offline](#run-it).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="doc/screenshot-dark.png">
  <img src="doc/screenshot.png" alt="TDR Painter with the &quot;Board launch + via stub&quot; example: painted profile and the TDR an instrument would show, return loss, insertion loss with the stub notch near 27 GHz, the power balance and ILD">
</picture>


## Run it

- **Online:** open **[sparamix.github.io/tdr-painter](https://sparamix.github.io/tdr-painter/)** in your browser.
  Nothing to install.
- **Offline:** open the latest [release](https://github.com/Sparamix/tdr-painter/releases/latest), download the
  `.html` file attached to it and open it in your browser. The page is one self-contained file and needs no network.
  The same file is `dist/index.html` in the release's source ZIP.

Releases are numbered 0.8.x. The number is not a countdown to 1.0: each release is meant to be used as it is. The
[changelog](CHANGELOG.md) says what changed, the [roadmap](ROADMAP.md) what may come next.


## Who is this for?

- **Students** in SI/PI, microwave and EM courses who want to see why a capacitive dip on a TDR becomes a rising S11,
  and why a via stub notches S21
- **Instructors** who need a live demo for lecture: 21 built-in examples with notes, and project files to hand out
- **Engineers new to TDR** learning to read an instrument’s TDR trace: launches, via stubs, rise-time resolution,
  masking by an earlier mismatch, ghost reflections
- **Lab engineers** learning what a good landing, a bad signal contact and a lifted ground look like, on a
  calibration short and on a microstrip

If something looks wrong or could teach better, please
[open an issue](https://github.com/Sparamix/tdr-painter/issues). That's how the tool gets better.


## What you can do

- **Paint** the impedance profile with Draw, Push / pull, Plateau, Smooth and Erase (Shift + scroll sizes the brush).
  Short bumps are labeled with their equivalent lumped L or C.
- **Drop in** a shunt C, series L, series R, an open or shorted stub, or a resistive attenuator. Drag, clone, lock or
  disable each one, or repeat it at a pitch for periodic loading.
- **Read** the TDR an instrument would show next to the profile you painted, with S11, S22, S21 and its fitted loss,
  ILD, and where the power goes.
- **Compare** with Data → Memory, as on a VNA: the stored curves stay on every plot while you edit.
- **Tune** the line, the dielectric (MEGTRON 6, 7, 8 or an FR-4 at their data-sheet points, or your own Dk and Df),
  conductor loss, port impedances, sweep range and the TDR window.
- **Save** a project as a `.tdrp` file, export it as readable JSON, or copy the S-parameters as Touchstone. See
  [doc/FILE_FORMAT.md](doc/FILE_FORMAT.md).
- **Set up** imperial or metric units, light or dark, a compact layout, and three experimental options: impedances
  from 1 mΩ to 1 MΩ, lengths from 1 mm to 1000 mm, and 250, 500 or 1000 cells along the line.


## Examples

The Example menu holds 21 channels in five groups, each with a short note on what to look at and what to try next:

| Group | Examples |
|---|---|
| Basics | clean line, impedance tolerance ripple, painted taper, lossy creep on a 10 in line |
| Discontinuities | shunt C vs series L, via stub resonance, a pad compensated with series L, Rx pad capacitance |
| TDR artifacts | resolution of two close pads, masking by an earlier mismatch, a ghost spike after a via stub |
| Realistic channels | board launch with a via stub, a 5 in serpentine with corner capacitance, two approximate backplane channels (card, connector, backplane, connector, card) |
| Probing | a GSG probe on a cal short and on a 42 Ω microstrip, each with a good landing, a bad signal contact and a lifted ground tip |

Each example is a plain project file in [`examples/`](examples/), bundled into the page at build time. New ones are
welcome: see [Contributing](#contributing).


## How it works

- **A row of cells.** The line is 500 equal cells, each a short lossy line of the impedance you painted, with the
  dropped-in elements on the cell edges. The S-parameters are the ABCD cascade of exactly that structure.
- **Loss.** A Djordjevic-Sarkar dielectric anchored at one data-sheet point, and a conductor with DC resistance
  plus a causal √f skin-effect term. Loss per inch is the same everywhere, so painting changes only reflections.
- **TDR.** S11 through a Kaiser window and an inverse FFT, shown as impedance: what an instrument of that bandwidth
  would display, masking and multiple reflections included.
- **Readouts.** Rise time and resolution, the equivalent L or C of a short bump (the TDR area method), and ILD as
  insertion loss minus its fitted smooth curve.
- **Limits.** 1-D TEM only: no coupling, radiation, mode conversion or surface roughness. It is a teaching model, not
  a field solver.

**The full description, with every equation and all references: [doc/HOW_IT_WORKS.md](doc/HOW_IT_WORKS.md).**
[doc/SOURCES.md](doc/SOURCES.md) lists each source with the statement it supports and the page it is on.


## Validation

The engine is checked against independent [scikit-rf](https://scikit-rf.org/) models of the same structures,
textbook closed forms and published data: **178 of 178 pass/fail checks pass**. S-parameters agree with scikit-rf to
4e-11 or better, the TDR to 2e-4 in ρ. This verifies the model; it does not validate it against your board.

What is checked: [validation/](validation/README.md). The results:
[validation/report/REPORT.md](validation/report/REPORT.md).


## Privacy

TDR Painter has no server side. The page sends nothing anywhere, uses no analytics or cookies, and keeps nothing in
browser storage; a project exists only as the file you save. A Content-Security-Policy in the page makes the browser
refuse any connection, and the tests fail if a network or storage call appears in the build.

The hosted copy is served by GitHub Pages, which logs every visitor's IP address
([GitHub Docs](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages#data-collection));
this project receives nothing from that log, and the offline copy touches no server at all. How to check all of this
yourself: [doc/PRIVACY.md](doc/PRIVACY.md).


## Contributing

Contributions are very welcome: new examples, physics corrections, bug reports, UI improvements.
[**CONTRIBUTING.md**](CONTRIBUTING.md) says how to submit an example and what may be shared (only synthetic structures
or data you are free to publish). No file yet? Use the
[*Example idea*](https://github.com/Sparamix/tdr-painter/issues/new?template=example-idea.md) template.

To work on the code, see [**doc/DEVELOP.md**](doc/DEVELOP.md): one `npm test` with no dependencies builds and checks
everything, and a table says where each part lives.


## Citing

Using TDR Painter in a course, a talk or a paper? *We'd love to hear about it!*
[Open an issue](https://github.com/Sparamix/tdr-painter/issues) or get in touch (see [Contact](#contact)).

Click **"Cite this repository"** in the GitHub sidebar for APA or BibTeX (it reads [`CITATION.cff`](CITATION.cff)),
or use:

> G. Maghlakelidze, "TDR Painter: an in-browser TDR and S-parameter teaching tool," version 0.8.19, 2026.
> [Online]. Available: <https://github.com/Sparamix/tdr-painter>


## Related

| Tool | Role |
|---|---|
| [octave-rf](https://github.com/Sparamix/octave-rf) | S-parameter network utilities for GNU Octave |
| [SQualCheck](https://github.com/Sparamix/SQualCheck) | S-parameter quality checking |
| [kit370](https://github.com/Sparamix/kit370) | A virtual de-embedding kit |
| [scikit-rf](https://scikit-rf.org/) | RF network analysis in Python; the reference for this project's validation |


## :warning: AI-Assisted Development Disclosure

This project was developed with the assistance of **Anthropic Claude Opus 5.5**. We believe in full transparency
about AI involvement in engineering work.

**We practice responsible vibe-coding.** AI accelerates development, but the physics in this tool goes through a
verification protocol before it ships:

1. **Independent reference models**: every validation structure is built a second time in scikit-rf from its own
   parts (RLGC lines, its Djordjevic-Svensson permittivity, tees, opens and shorts, lumped elements). S-parameters
   agree to 4e-11, the TDR to 2e-4 in ρ; 178/178 pass/fail checks pass.

2. **Physics and textbook checks**: DC limits, passivity, energy conservation, causality (with non-causal negative
   controls that must fail), the Beatty closed form, the quarter-wave stub null, the Bloch stopband and the
   minimum-loss pad formula.

3. **Literature check**: a separate Claude session checked every cited statement, equation and reference entry of
   v0.8.10 against the sources, page by page (133 items), under the author's direction. Its findings were fixed in
   v0.8.11; [doc/SOURCES.md](doc/SOURCES.md) lists every source and what it supports.

4. **The protocol finds real bugs**: it showed that the TDR was drawn half a sample (1.2 ps) early, up to 3 Ω off on
   sharp edges, which was fixed before release. See the
   [findings](validation/report/REPORT.md#findings).

5. **Outside data**: a VNA measurement and an ANSYS Circuit simulation published with scikit-rf are compared as well
   (informational).

6. **Automated tests**: 185 unit, container, example and privacy checks run on every push; every built-in example
   must open cleanly and simulate as passive; a browser smoke test exercises the UI and confirms that the page makes
   no network requests.

7. **Clean-room implementation**: the engine is written from published equations (Djordjevic-Sarkar, the TDR area
   method, the fitted-loss ILD); no proprietary code was referenced. scikit-rf is used only as an independent
   reference in the validation, not in the page.

8. **Open to community scrutiny**: the validation code, reference files and report are in the repository.
   Independent checks and bug reports are welcome via [GitHub Issues](https://github.com/Sparamix/tdr-painter/issues).

The AI assisted with code generation, documentation and the verification workflow. The human author (a signal
integrity engineer) set the scope and the physics, chose the validation cases, reviewed the results and made the
engineering decisions.


## Attribution and scope

TDR Painter is a teaching model: a 1-D cascade of TEM line cells, not a field solver or a substitute for measurement.
Naming a product, a material or an instrument (MEGTRON, Keysight, Anritsu, ANSYS and others) is descriptive only and
implies no affiliation with, sponsorship by, or endorsement from its owner. All trademarks belong to their respective
owners. The validation's measurement and simulation data come from scikit-rf's examples under its BSD license; see
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).


## License

TDR Painter is free software: you can redistribute it and/or modify it under the terms of the
**GNU General Public License, version 3 or (at your option) any later version**; see [LICENSE](LICENSE). In short:
use it, teach with it, change it, share it; if you distribute a modified version, share its source under the same
license.

Embedded fonts are under the SIL Open Font License 1.1, and the validation's third-party data under scikit-rf's BSD
3-Clause license; see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).


## Contact

**Giorgi Maghlakelidze**
giorgi.snp [at] pm.me · [linkedin.com/in/giorgim](https://linkedin.com/in/giorgim)


---

**Note**: This tool is intended for education, not mission-critical use. While we strive for accuracy, please always
validate critical results with established professional tools and measurements.

<p align="center">Made with ❤️ for the Signal Integrity Community</p>
