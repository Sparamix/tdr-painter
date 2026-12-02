# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Giorgi Maghlakelidze. Part of TDR Painter (Sparamix).
"""Browser smoke test for dist/index.html.

    pip install playwright && playwright install chromium   # or set CHROME=/path/to/chrome
    npm run build && python test/ui_smoke.py
"""
import asyncio
import io
import json
import os
import zipfile
import pathlib
import sys

from playwright.async_api import async_playwright

ROOT = pathlib.Path(__file__).resolve().parents[1]
PAGE = (ROOT / "dist" / "index.html").as_uri()
fails = []


def check(name, ok, detail=""):
    print(f"{'PASS' if ok else 'FAIL'}  {name}{('  ' + str(detail)) if detail else ''}")
    if not ok:
        fails.append(name)


async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch(executable_path=os.environ.get("CHROME") or None, args=["--no-sandbox"])
        pg = await browser.new_page(viewport={"width": 1400, "height": 1000}, accept_downloads=True)
        errors, requests = [], []
        pg.on("request", lambda r: requests.append(r.url))
        pg.on("pageerror", lambda e: errors.append(str(e)))
        pg.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        await pg.goto(PAGE)
        await pg.wait_for_timeout(600)
        st = lambda js: pg.evaluate(js)
        cv = await pg.locator("#tdr").bounding_box()

        # the favicon must be an image the browser can decode (a raw '#' in its data: URI once cut the SVG short)
        fav = await st("""(async () => {
          const l = document.querySelector('link[rel="icon"]'); if (!l) return 'no link';
          const im = document.createElement('img'); im.src = l.href;
          try { await im.decode(); return im.naturalWidth > 0 ? 'ok' : 'empty'; } catch (e) { return 'cannot decode'; }
        })()""")
        check("favicon decodes in the browser", fav == "ok", fav)

        async def chip_center(eid):
            # chips are laid out on the next animation frame, so wait for this one to be drawn
            await pg.wait_for_function("id => (__tdrState.chips || []).some(c => c.id === id)", arg=eid, timeout=2000)
            chips = await st("__tdrState.chips")
            c = next(c for c in chips if c["id"] == eid)
            return cv["x"] + (c["x0"] + c["x1"]) / 2, cv["y"] + (c["y0"] + c["y1"]) / 2

        async def drag(x, y, dx):
            await pg.mouse.move(x, y)
            await pg.mouse.down()
            await pg.mouse.move(x + dx, y, steps=8)
            await pg.mouse.up()

        # select and drag the first element chip
        first = await st("__tdrState.elems[0].id")
        x0 = await st("__tdrState.elems[0].x")
        x, y = await chip_center(first)
        await pg.mouse.click(x, y)
        check("chip click selects element", await st("__tdrState.selId") == first)
        await drag(x, y, 100)
        x1 = await st("__tdrState.elems[0].x")
        check("unlocked chip drags", x1 > x0 + 0.05, (x0, x1))

        # lock: chip and position field stop moving the element
        await pg.click("#edLock")
        check("lock sets the flag", await st("__tdrState.elems[0].locked") is True)
        check("lock disables the position field", await pg.locator("#edXN").is_disabled())
        x, y = await chip_center(first)
        await drag(x, y, 120)
        check("locked chip does not drag", abs(await st("__tdrState.elems[0].x") - x1) < 1e-9)
        check("locked chip still selects", await st("__tdrState.selId") == first)
        check("lock freezes every value and Remove, but not Enabled or Clone",
              await pg.is_disabled("#edValN") and await pg.is_disabled("#edXN") and await pg.is_disabled("#edCntN")
              and await pg.is_disabled("#edDel") and not await pg.is_disabled("#edEn") and not await pg.is_disabled("#edClone"))
        # clone: new unlocked copy beside the source, selected, same values
        n_before = await st("__tdrState.elems.length")
        await pg.click("#edClone")
        clone = await st("__tdrState.elems[__tdrState.elems.length - 1]")
        src = await st(f"__tdrState.elems.find(e => e.id === {first})")
        check("clone adds one element", await st("__tdrState.elems.length") == n_before + 1)
        check("clone is selected and unlocked", await st("__tdrState.selId") == clone["id"] and clone["locked"] is False)
        same = all(clone.get(k) == src.get(k) for k in ("type", "value", "stubZ", "stubLen", "count", "pitch"))
        check("clone copies values", same)
        check("clone sits beside the source", 0 < abs(clone["x"] - src["x"]) <= 0.25, (src["x"], clone["x"]))
        cx, cy = await chip_center(clone["id"])
        await drag(cx, cy, 60)
        check("clone drags while source stays", await st(f"__tdrState.elems.find(e => e.id === {clone['id']}).x") > clone["x"] + 0.02
              and abs(await st(f"__tdrState.elems.find(e => e.id === {first}).x") - x1) < 1e-9)
        await pg.click("#undo")
        await pg.click("#undo")
        check("undo removes the clone", await st("__tdrState.elems.length") == n_before)
        await pg.click("#undo")
        check("undo unlocks", await st(f"__tdrState.elems.find(e => e.id === {first}).locked") is False)

        # paint with Push / pull
        await pg.click("[data-tool=push]")
        before = await st("Math.max(...__tdrState.prof)")
        px = cv["x"] + cv["width"] * 0.55
        await pg.mouse.move(px, cv["y"] + 160)
        await pg.mouse.down()
        await pg.mouse.move(px, cv["y"] + 100, steps=8)
        await pg.mouse.up()
        after = await st("Math.max(...__tdrState.prof)")
        check("push tool raises the profile", after > before + 2, (before, after))
        await pg.click("#undo")
        check("undo restores the profile", abs(await st("Math.max(...__tdrState.prof)") - before) < 1e-9)

        # every example loads
        n = await pg.locator("#preset option").count()
        for i in range(1, n):
            await pg.select_option("#preset", str(i - 1))
            await pg.wait_for_timeout(60)
        check("all examples load", True, f"{n - 1} examples")

        # ---- projects: save -> change -> open restores exactly ----
        await pg.select_option("#preset", label="Board launch + via stub")
        await pg.fill("#p_DkN", "3.7"); await pg.press("#p_DkN", "Enter")
        await pg.fill("#p_zRxN", "85"); await pg.press("#p_zRxN", "Enter")
        await st("(() => { const e = __tdrState.elems[0]; e.locked = true; })()")
        await pg.fill("#projName", "Via study / rev:A")
        snap_js = "JSON.stringify({P: __tdrState.P, prof: Array.from(__tdrState.prof, v => Math.round(v * 1000) / 1000), el: __tdrState.elems.map(({id, ...e}) => e)})"
        before = await st(snap_js)
        async with pg.expect_download() as dl_info:
            await pg.click("#projSave")
        dl = await dl_info.value
        check("save writes <name>.tdrp", dl.suggested_filename == "Via study rev A.tdrp", dl.suggested_filename)
        tdrp_bytes = pathlib.Path(await dl.path()).read_bytes()
        with zipfile.ZipFile(io.BytesIO(tdrp_bytes)) as z:
            check(".tdrp is a valid ZIP whose CRCs check out", z.testzip() is None and z.namelist() == ["project.json"])
            doc = json.loads(z.read("project.json"))
        check(".tdrp holds a v1 project", doc.get("format") == "tdr-painter-project" and doc.get("formatVersion") == 1)
        async with pg.expect_download() as dl_info:
            await pg.click("#projJson")
        dl = await dl_info.value
        saved_json = pathlib.Path(await dl.path()).read_text()
        check("Export JSON writes <name>.json with the same project", dl.suggested_filename == "Via study rev A.json"
              and {k: v for k, v in json.loads(saved_json).items() if k != "savedAt"} == {k: v for k, v in doc.items() if k != "savedAt"})
        check(".tdrp is smaller than the JSON export", len(tdrp_bytes) < len(saved_json), f"{len(saved_json)} -> {len(tdrp_bytes)} B")

        tmp_t = ROOT / "test" / "_roundtrip.tdrp"
        tmp = ROOT / "test" / "_roundtrip.json"
        for label, path, data in ((".tdrp", tmp_t, tdrp_bytes), ("JSON", tmp, saved_json.encode())):
            await pg.select_option("#preset", label="45 Ω trace (impedance tolerance)")   # replace everything
            await pg.fill("#p_DkN", "4.2"); await pg.press("#p_DkN", "Enter")
            path.write_bytes(data)
            await pg.set_input_files("#projFile", str(path))
            await pg.wait_for_timeout(150)
            check(f"open {label} restores params, profile and elements", await st(snap_js) == before)
            check(f"open {label} restores the project name", await pg.input_value("#projName") == "Via study / rev:A")
        await pg.click("#undo")
        check("undo after open restores the previous project", await st("__tdrState.P.Dk") == 4.2)

        # a damaged .tdrp is refused and nothing changes
        bad = bytearray(tdrp_bytes); bad[len(bad) // 3] ^= 0x10
        tmp_t.write_bytes(bytes(bad))
        await pg.set_input_files("#projFile", str(tmp_t))
        await pg.wait_for_timeout(150)
        check("damaged .tdrp is refused, state unchanged", "damaged" in await pg.inner_text("#projStatus") and await st("__tdrState.P.Dk") == 4.2,
              await pg.inner_text("#projStatus"))
        tmp_t.write_bytes(tdrp_bytes[: len(tdrp_bytes) - 40])
        await pg.set_input_files("#projFile", str(tmp_t))
        await pg.wait_for_timeout(150)
        check("truncated .tdrp is refused", "damaged" in await pg.inner_text("#projStatus") and await st("__tdrState.P.Dk") == 4.2)
        tmp_t.unlink()

        # malformed and foreign files are refused without changing anything
        tmp.write_text("{not json")
        await pg.set_input_files("#projFile", str(tmp))
        await pg.wait_for_timeout(100)
        check("invalid JSON is refused", "isn’t valid JSON" in await pg.inner_text("#projStatus") and await st("__tdrState.P.Dk") == 4.2)
        tmp.write_text(json.dumps({"format": "something-else"}))
        await pg.set_input_files("#projFile", str(tmp))
        await pg.wait_for_timeout(100)
        check("foreign JSON is refused", "isn’t a TDR Painter project" in await pg.inner_text("#projStatus"))
        hostile = dict(doc, params=dict(doc["params"], Dk=1e9, lenIn=-5, zTx="x"), elements=[{"type": "__proto__"}, {"type": "C", "x": 99, "value": 1e6, "count": 1e6}])
        tmp.write_text(json.dumps(hostile))
        await pg.set_input_files("#projFile", str(tmp))
        await pg.wait_for_timeout(100)
        clamped = await st("({Dk: __tdrState.P.Dk, len: __tdrState.P.lenIn, zTx: __tdrState.P.zTx, el: __tdrState.elems.map(e => [e.type, e.x, e.value, e.count])})")
        check("out-of-range values are clamped", clamped == {"Dk": 6, "len": 0.25, "zTx": 50, "el": [["C", 0.25, 1, 30]]}, clamped)
        tmp.unlink()

        # ---- Touchstone export: a .s2p file and the same text for the clipboard ----
        await pg.select_option("#preset", label="Board launch + via stub")
        await pg.wait_for_timeout(150)
        labels = [(await b.inner_text()).strip() for b in await pg.locator('[data-panel="export"] .inline button').all()]
        check("Export has a file button and a copy button, each with an icon", labels == ["*.S2P file", "S2P text"]
              and await pg.locator('#saveS2p svg, #copyS2p svg').count() == 2, labels)

        async def save_s2p():
            async with pg.expect_download() as dl_info:
                await pg.click("#saveS2p")
            dl = await dl_info.value
            return dl.suggested_filename, pathlib.Path(await dl.path()).read_text()
        rows = lambda text: [l for l in text.splitlines() if l[:1] not in ("!", "#", "[", "")]

        name, v1 = await save_s2p()
        check("equal ports: <name>.s2p, Touchstone 1 with the reference on the option line",
              name == "Board launch + via stub.s2p" and "# GHz S RI R 50" in v1.splitlines() and not any(l.startswith("[") for l in v1.splitlines())
              and len(rows(v1)) == 1001 and all(len(r.split()) == 9 for r in rows(v1)), name)
        check("the status line names the saved file", "Board launch + via stub.s2p" in await pg.inner_text("#s2pMsg"), await pg.inner_text("#s2pMsg"))

        await pg.fill("#p_zRxN", "85"); await pg.press("#p_zRxN", "Enter")
        await pg.fill("#projName", "Via study / rev:A")
        await pg.wait_for_timeout(200)
        name, v2 = await save_s2p()
        head = [l for l in v2.splitlines() if l[:1] in ("#", "[")]
        check("unequal ports: Touchstone 2.0 with one [Reference] impedance per port",
              name == "Via study rev A.s2p" and head == ["[Version] 2.0", "# GHz S RI R 50", "[Number of Ports] 2", "[Two-Port Data Order] 21_12",
                                                        "[Reference] 50 85", "[Number of Frequencies] 1001", "[Network Data]", "[End]"]
              and len(rows(v2)) == 1001 and v2.rstrip().endswith("[End]"), head)

        # the copy button hands over the same text; without a clipboard it shows the text to copy by hand
        await pg.evaluate("Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (t) => { window.__clip = t; } }, configurable: true })")
        await pg.click("#copyS2p"); await pg.wait_for_timeout(100)
        check("S2P text copies what the file holds", await pg.evaluate("window.__clip") == v2 and "1001 points" in await pg.inner_text("#s2pMsg"))
        await pg.evaluate("Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })")
        await pg.click("#copyS2p"); await pg.wait_for_timeout(100)
        check("without a clipboard the text is shown to copy by hand", await pg.is_visible("#s2pbox") and await pg.input_value("#s2pbox") == v2)
        await pg.select_option("#preset", label="Board launch + via stub")

        # ---- side-panel order ----
        first = await pg.evaluate("document.querySelector('#rail .group').dataset.panel")
        check("the first panel's up arrow is disabled", first == "range" and await pg.is_disabled('[data-move="range"][data-dir="-1"]'))
        await pg.click('[data-move="ports"][data-dir="-1"]')
        await pg.click('[data-move="ports"][data-dir="-1"]')
        order = await pg.evaluate("[...document.querySelectorAll('#rail .group')].map(g => g.dataset.panel)")
        check("Ports moved up two places, controls still bound",
              order == ["range", "line", "ports", "diel", "cond", "sweep", "export"] and await pg.input_value("#p_zTxN") == "50", order)
        await pg.fill("#p_zRxN", "60"); await pg.press("#p_zRxN", "Enter")
        check("a moved panel's inputs still work", await st("__tdrState.P.zRx") == 60)
        async with pg.expect_download() as dl_info:
            await pg.click("#projJson")
        pdoc = json.loads(pathlib.Path(await (await dl_info.value).path()).read_text())
        check("panel order is saved in the view", pdoc["view"]["panels"][:3] == ["range", "line", "ports"])
        await pg.click('[data-move="sweep"][data-dir="-1"]', modifiers=["Shift"])
        order = await pg.evaluate("[...document.querySelectorAll('#rail .group')].map(g => g.dataset.panel)")
        check("Shift-click on up sends a panel to the top", order[0] == "sweep", order)
        await pg.click('[data-move="sweep"][data-dir="1"]', modifiers=["Shift"])
        order = await pg.evaluate("[...document.querySelectorAll('#rail .group')].map(g => g.dataset.panel)")
        check("Shift-click on down sends it to the bottom", order[-1] == "sweep", order)
        await pg.click('[data-move="export"][data-dir="1"]')
        await pg.click('[data-move="ports"][data-dir="1"]'); await pg.click('[data-move="ports"][data-dir="1"]')
        await pg.fill("#p_zRxN", "50"); await pg.press("#p_zRxN", "Enter")

        # ---- attenuator ----
        await pg.select_option("#preset", label="Clean 50 Ω line")
        await pg.click("[data-add=pad]")
        await pg.fill("#edZoutN", "75"); await pg.press("#edZoutN", "Enter")
        await pg.fill("#edValN", "0.1"); await pg.press("#edValN", "Enter")
        pad = await st("__tdrState.elems.find(e => e.id === __tdrState.selId)")
        check("attenuator 50 -> 75 ohm is held at the 5.72 dB minimum-loss pad", pad["type"] == "pad" and abs(pad["value"] - 5.72) < 1e-9, pad)
        check("attenuator hint lists the T-pad resistors", "to ground" in await pg.inner_text("#edHint"))
        # hints: one fact per line, each its own span, the computed value in bold, no sentences
        hint_lines = "Array.from(document.querySelectorAll('#edHint > span'), s => [s.innerText, Array.from(s.querySelectorAll('b'), b => b.innerText)])"
        hl = await st(hint_lines)
        check("attenuator hint: resistors, least loss and what it does to a mismatch, one per line",
              len(hl) == 3 and hl[1][1] == ["5.72 dB"] and hl[2][1] == ["11.4 dB"] and not any(l[0].endswith(".") for l in hl), hl)
        await pg.click("[data-add=stub]")
        hl = await st(hint_lines)
        check("open stub hint: the notch, the 3 dB point (≈) and the capacitance, each on its own line with its value in bold",
              hl == [["λ/4 notch in S21 near v/(4ℓ) = 26.9 GHz", ["26.9 GHz"]], ["Stub alone: −3 dB in S21 at ≈ 18.2 GHz", ["18.2 GHz"]],
                     ["TDR dip of stub’s capacitance ℓ/(vZ) = 207 fF", ["207 fF"]]], hl)
        await pg.click("#edDel")

        # ---- memory traces: Data → Memory, Hide/Show, Clear ----
        await pg.select_option("#preset", label="Clean 50 Ω line")
        check("memory buttons start disabled", await pg.is_disabled("#memShow") and await pg.is_disabled("#unpin"))
        await pg.click("#pin")
        check("Data → Memory stores and shows the memory traces",
              await st("!!__tdrState.ref && __tdrState.memShow") and await pg.is_visible("#lgRefT") and not await pg.is_disabled("#unpin"))
        await pg.click("#memShow")
        check("Hide memory hides them and offers Show memory",
              not await pg.is_visible("#lgRefT") and (await pg.inner_text("#memShow")).strip() == "Show memory" and await st("!!__tdrState.ref"))
        await pg.click("#memShow")
        await pg.click("#unpin")
        check("Clear memory discards them", await st("__tdrState.ref") is None and await pg.is_disabled("#memShow"))

        # ---- material list in the Dielectric panel ----
        mat = "[document.querySelector('#matSel').value, __tdrState.P.Dk, __tdrState.P.Df, __tdrState.P.frefGHz, document.querySelector('#matNote').textContent]"
        await pg.select_option("#preset", label="Clean 50 Ω line")
        m = await st(mat)
        check("the default dielectric shows as MEGTRON 6, with its data sheet in the note", m[:4] == ["meg6", 3.35, 0.004, 12] and "17061630" in m[4], m)
        await pg.select_option("#matSel", "meg8")
        m = await st(mat)
        check("picking MEGTRON 8 loads its Dk, Df and f_ref", m[:4] == ["meg8", 3.08, 0.0012, 14] and "22071526" in m[4]
              and await pg.input_value("#p_DfN") == "0.0012" and await pg.input_value("#p_frefGHzN") == "14", m)
        await pg.select_option("#matSel", "fr4")
        m = await st(mat)
        check("picking FR-4 loads Isola 370HR at 10 GHz", m[:4] == ["fr4", 3.92, 0.025, 10] and "370HR" in m[4], m)
        await pg.fill("#p_DkN", "4.1"); await pg.press("#p_DkN", "Enter")
        m = await st(mat)
        check("changing a value by hand shows Custom values", m[0] == "custom" and m[1] == 4.1, m)
        await pg.select_option("#matSel", "meg7")
        await pg.click("#undo")
        m = await st(mat)
        check("Undo takes a material pick back", m[0] == "custom" and m[1:4] == [4.1, 0.025, 10], m)
        await pg.select_option("#matSel", "meg6")

        # ---- experimental length range: 1 mm to 1000 mm ----
        ln = "[__tdrState.P.lenIn, __tdrState.P.extremeLen, document.querySelector('#p_lenInN').min, document.querySelector('#p_lenInN').max, +document.querySelector('#brush').min, +document.querySelector('#brush').max]"
        await pg.select_option("#preset", label="Clean 50 Ω line")
        await pg.fill("#p_lenInN", "100"); await pg.press("#p_lenInN", "Enter")
        check("normal range: length stops at 25 in", (await st(ln))[:4] == [25, False, "0.25", "25"])
        await pg.click("#gear"); await pg.check("#optLen"); await pg.keyboard.press("Escape")
        v = await st(ln)
        check("Allow very short and very long lines: the Length box takes 1 mm to 1000 mm", v[1] is True and v[2:4] == ["0.03937", "39.37"]
              and "1 mm to 1000 mm" in await pg.inner_text("[data-panel=line]") and not await pg.is_hidden("#gearDot"), v)
        await pg.fill("#p_lenInN", "39.37"); await pg.press("#p_lenInN", "Enter")
        await pg.wait_for_timeout(250)
        v = await st(ln)
        check("a 1000 mm line solves without an error, and the brush goes up to a tenth of the line",
              abs(v[0] - 39.37) < 1e-9 and v[4:] == [5, 3950] and await st("__tdrState.elems.length === 0") and len(errors) == 0, [v, errors[:2]])
        await pg.fill("#p_lenInN", "0.001"); await pg.press("#p_lenInN", "Enter")
        await pg.wait_for_timeout(250)
        v = await st(ln)
        check("a 1 mm line: length held at 1 mm, brush from 0.5 mil", abs(v[0] - 1 / 25.4) < 1e-12 and v[4:] == [0.5, 400] and await pg.input_value("#p_lenInN") == "0.0394", v)
        await pg.click("[data-add=C]")
        xs = await st("[__tdrState.elems[0].x, +document.querySelector('#edXN').step]")
        check("on a 1 mm line an element lands mid-line, on 0.05 mil steps", abs(xs[0] - 0.01970) < 1e-9 and xs[1] == 0.00005, xs)
        await pg.click("#edDel")
        await pg.click("#gear"); await pg.click("[data-units=metric]"); await pg.keyboard.press("Escape")
        mmv = await st("[document.querySelector('#p_lenInN').min, document.querySelector('#p_lenInN').max, document.querySelector('#p_lenInN').value]")
        check("in millimeters the Length box runs from 1 to 1000 and shows 1", mmv == ["1", "1000", "1"], mmv)
        await pg.click("#gear"); await pg.click("[data-units=imperial]"); await pg.keyboard.press("Escape")
        await pg.click("#gear"); await pg.uncheck("#optLen"); await pg.keyboard.press("Escape")
        v = await st(ln)
        check("turning it off brings the length back to 0.25 in and the brush to 5 to 400 mil", v == [0.25, False, "0.25", "25", 5, 400], v)
        await pg.click("#undo")
        check("Undo restores the 1 mm line", (await st(ln))[1] is True and abs((await st(ln))[0] - 1 / 25.4) < 1e-12)
        await pg.select_option("#preset", label="Clean 50 Ω line")
        check("an example without the flag turns the option off", (await st(ln))[:2] == [2, False] and await pg.is_hidden("#gearDot"))

        # ---- experimental cell count: Lite 250, Default 500, High 1000 ----
        cells = "[__tdrState.prof.length, document.querySelector('[data-cells][aria-pressed=true]').dataset.cells, document.querySelector('#gearDot').hidden]"
        mid = "document.querySelector('#fread').innerText.split('\\n').find(l => l.startsWith('At '))"
        await pg.select_option("#preset", label="Board launch + via stub")
        await pg.wait_for_timeout(200)
        s500 = await st(mid)
        note = "document.querySelector('#cellNote').innerText"
        check("the default is 500 cells, and the Transmission line panel says so", await st(cells) == [500, "500", True] and await st(note) == "500 cells × 4 mil", await st(note))
        await pg.click("#gear"); await pg.click("[data-cells='1000']"); await pg.keyboard.press("Escape")
        await pg.wait_for_timeout(200)
        check("High: 1000 cells, each cell split, the same S-parameters", await st(cells) == [1000, "1000", False] and await st(mid) == s500
              and "Cell 2 mil" in await pg.inner_text("#tread"), [await st(cells), s500, await st(mid)])
        check("the panel shows the count and the cell length, and nothing is printed at the top",
              await st(note) == "1000 cells × 2 mil" and "cells" not in await pg.inner_text("#projStatus"), [await st(note), await pg.inner_text("#projStatus")])
        await pg.fill("#p_lenInN", "5"); await pg.press("#p_lenInN", "Enter")
        check("the cell length follows the line length", await st(note) == "1000 cells × 5 mil", await st(note))
        await pg.click("#gear"); await pg.click("[data-units=metric]"); await pg.keyboard.press("Escape")
        check("and the units", await st(note) == "1000 cells × 0.127 mm", await st(note))
        await pg.click("#gear"); await pg.click("[data-units=imperial]"); await pg.keyboard.press("Escape")
        await pg.fill("#p_lenInN", "2"); await pg.press("#p_lenInN", "Enter")
        await pg.wait_for_timeout(200)
        async with pg.expect_download() as dl_info:
            await pg.click("#projJson")
        hi_doc = json.loads(pathlib.Path(await (await dl_info.value).path()).read_text())
        check("a High project saves 1000 cells", hi_doc["profile"]["cells"] == 1000 and sum(r[1] for r in hi_doc["profile"]["runs"]) == 1000)
        await pg.click("#gear"); await pg.click("[data-cells='250']"); await pg.keyboard.press("Escape")
        await pg.wait_for_timeout(200)
        check("Lite: 250 cells, merged", await st(cells) == [250, "250", False] and await st(note) == "250 cells × 8 mil" and len(errors) == 0, [await st(cells), await st(note), errors[:2]])
        await pg.click("[data-tool=draw]")
        await pg.mouse.move(cv["x"] + cv["width"] * 0.5, cv["y"] + cv["height"] * 0.3); await pg.mouse.down()
        await pg.mouse.move(cv["x"] + cv["width"] * 0.55, cv["y"] + cv["height"] * 0.3, steps=4); await pg.mouse.up()
        check("painting works on 250 cells", await st("__tdrState.prof.length === 250 && new Set(__tdrState.prof).size > 3") and len(errors) == 0, errors[:2])
        await pg.click("#undo"); await pg.click("#undo")
        await pg.wait_for_timeout(200)   # the readout is redrawn on the next frame
        check("Undo goes back to the 1000 cells", await st(cells) == [1000, "1000", False] and await st(mid) == s500, [await st(cells), await st(mid), s500])
        tmp.write_text(json.dumps(hi_doc))
        await pg.select_option("#preset", label="Clean 50 Ω line")
        check("an example opens on 500 cells again", await st(cells) == [500, "500", True])
        await pg.set_input_files("#projFile", str(tmp))
        await pg.wait_for_timeout(200)
        check("opening the High project brings back 1000 cells", await st(cells) == [1000, "1000", False] and await st(mid) == s500)
        await pg.select_option("#preset", label="Clean 50 Ω line")

        # ---- Shift + scroll over the plot sizes the brush ----
        brush = "[__tdrState.brushMil, +document.querySelector('#brush').value]"
        await pg.click("[data-tool=push]")
        await pg.mouse.move(cv["x"] + cv["width"] / 2, cv["y"] + cv["height"] / 2)
        b0 = (await st(brush))[0]
        await pg.mouse.wheel(0, -100)
        check("scroll without Shift leaves the brush alone", await st(brush) == [b0, b0])
        await pg.keyboard.down("Shift")
        await pg.mouse.wheel(0, -100)
        up = await st(brush)
        check("Shift + scroll up grows the brush, and the slider follows", up[0] > b0 and up[0] == up[1], [b0, up])
        await pg.mouse.wheel(0, 100); await pg.mouse.wheel(0, 100)
        dn = await st(brush)
        check("Shift + scroll down shrinks it", dn[0] < b0 and dn[0] == dn[1], [b0, dn])
        for _ in range(60): await pg.mouse.wheel(0, 100)
        lo = await st(brush)
        for _ in range(60): await pg.mouse.wheel(0, -100)
        hi = await st(brush)
        check("the brush stays within the slider's range", lo == [5, 5] and hi == [400, 400], [lo, hi])
        await pg.click("[data-tool=draw]")
        await pg.mouse.move(cv["x"] + cv["width"] / 2, cv["y"] + cv["height"] / 2)
        await pg.mouse.wheel(0, 100)
        check("with Draw, which has no brush size, Shift + scroll does nothing", await st(brush) == hi)
        await pg.keyboard.up("Shift")
        await pg.evaluate("(() => { const b = document.querySelector('#brush'); b.value = 60; b.dispatchEvent(new Event('input', { bubbles: true })); })()")

        # ---- metric display units ----
        await pg.select_option("#preset", label="Board launch + via stub")
        await pg.click("#gear")
        await pg.click("[data-units=metric]")
        await pg.keyboard.press("Escape")
        check("metric: line length shows in mm, stored in inches",
              await pg.input_value("#p_lenInN") == "50.8" and await st("__tdrState.P.lenIn") == 2
              and "mm" in await pg.inner_text("#brushOut"))
        check("metric: conductor loss per cm", abs(float(await pg.input_value("#p_condLossN")) - 0.4 / 2.54) < 1e-3)
        await pg.click("[data-add=stub]")
        await pg.fill("#edLenN", "1"); await pg.press("#edLenN", "Enter")
        await pg.fill("#edXN", "25.4"); await pg.press("#edXN", "Enter")
        sel = await st("__tdrState.elems.find(e => e.id === __tdrState.selId)")
        check("metric: a 1 mm stub at 25.4 mm is stored as 39.37 mil at 1 in", abs(sel["stubLen"] - 39.37) < 1e-9 and abs(sel["x"] - 1) < 1e-9, sel)
        async with pg.expect_download() as dl_info:
            await pg.click("#projJson")
        mdoc = json.loads(pathlib.Path(await (await dl_info.value).path()).read_text())
        check("metric is saved as a view setting, the file keeps inches", mdoc["view"]["units"] == "metric" and mdoc["params"]["lenIn"] == 2)
        await pg.click("#gear")
        await pg.click("[data-units=imperial]")
        await pg.keyboard.press("Escape")
        check("back to imperial", await pg.input_value("#p_lenInN") == "2" and "mil" in await pg.inner_text("#brushOut"))
        tmp.write_text(json.dumps(mdoc))
        await pg.set_input_files("#projFile", str(tmp))
        await pg.wait_for_timeout(150)
        check("opening a metric project switches the display to metric", await st("__tdrState.units") == "metric" and await pg.input_value("#p_lenInN") == "50.8")
        await pg.click("#gear"); await pg.click("[data-units=imperial]"); await pg.keyboard.press("Escape")

        # ---- conductor and dielectric loss switch separately ----
        await pg.select_option("#preset", label="Clean 50 Ω line")
        await pg.check("#p_condLossless")
        check("lossless conductor alone: conductor off, dielectric on",
              await st("[__tdrState.P.condLossless, __tdrState.P.dielLossless, __tdrState.P.lossless]") == [True, False, False]
              and await pg.is_disabled("#p_condLossN") and not await pg.is_disabled("#p_DfN"))
        await pg.check("#p_dielLossless")
        check("both checks make the line lossless", await st("__tdrState.P.lossless") is True and await pg.is_disabled("#p_DfN")
              and not await pg.is_disabled("#p_DkN"))
        check("the transmission-line master check follows both", await pg.is_checked("#p_lossless"))
        await pg.uncheck("#p_lossless")
        check("unticking the master turns both losses back on",
              await st("[__tdrState.P.condLossless, __tdrState.P.dielLossless, __tdrState.P.lossless]") == [False, False, False]
              and not await pg.is_checked("#p_condLossless"))
        await pg.check("#p_dielLossless")
        check("one part alone half-ticks the master", await pg.evaluate("document.querySelector('#p_lossless').indeterminate"))
        await pg.uncheck("#p_dielLossless")
        legacy = dict(doc, params={k: v for k, v in doc["params"].items() if k not in ("condLossless", "dielLossless")})
        legacy["params"]["lossless"] = True
        tmp.write_text(json.dumps(legacy))
        await pg.set_input_files("#projFile", str(tmp))
        await pg.wait_for_timeout(150)
        check("an older project's lossless: true ticks both checks",
              await pg.is_checked("#p_condLossless") and await pg.is_checked("#p_dielLossless"))

        # ---- settings menu: log axis and the experimental wide impedance range ----
        await pg.select_option("#preset", label="Clean 50 Ω line")
        await pg.click("#gear")
        check("gear opens the settings panel", await pg.is_visible("#gearPanel") and await pg.get_attribute("#gear", "aria-expanded") == "true")
        check("the settings panel no longer holds a theme group", await pg.locator("[data-theme-pick]").count() == 0)
        await pg.check("#optWide")
        check("wide range on: flag set, Rx Short/Open shown, Rx box takes 1 mohm",
              await st("__tdrState.P.extremeZ") is True and await pg.is_visible("#rxShort") and await pg.get_attribute("#p_zRxN", "min") == "0.001")
        await pg.click("#rxShort")
        await pg.wait_for_timeout(120)
        check("Short sets Rx to 1 mohm", await st("__tdrState.P.zRx") == 0.001)
        late = await pg.inner_text("#tread")
        lv = late.split("Late level")[1].split()
        lv_ohm = float(lv[0]) * {"mΩ": 1e-3, "Ω": 1, "kΩ": 1e3}[lv[1]]
        check("TDR late level falls toward a short (lossy line: skin-effect creep still above Rdc)", lv_ohm < 5, late)
        await pg.keyboard.press("Escape")
        check("Escape closes the panel", not await pg.is_visible("#gearPanel"))
        await pg.check("#optLog")
        rng = await st("[__tdrState.zLog, __tdrState.zMin, __tdrState.zMax]")
        check("log axis on, fitted to a positive range", rng[0] is True and 0 < rng[1] < 0.5 and rng[2] >= 50, rng)
        check("plot range sits at the top of the rail, with Autoscale",
              await pg.evaluate("document.querySelector('#rail .group').contains(document.querySelector('#zFit'))")
              and (await pg.inner_text("#zFit")).strip() == "Autoscale")
        check("How the model works sits in the main column",
              await pg.evaluate("document.querySelector('section.stage').contains(document.querySelector('#modelNotes'))"))
        await pg.click("[data-add=stub]")
        await pg.fill("#edZN", "0.001"); await pg.press("#edZN", "Enter")
        check("stub impedance takes 1 mohm", await st("__tdrState.elems.find(e => e.id === __tdrState.selId).stubZ") == 0.001)
        # the experimental-range star is markup in the label; it must not leak into the number box's attributes
        box = await st("(() => { const n = document.querySelector('#edZN'); return [n.getAttribute('aria-label'), n.closest('.pair').innerText, document.querySelector('#p_zTxN').getAttribute('aria-label')]; })()")
        check("experimental range: number boxes keep a plain aria-label and no stray text", '<' not in box[0] and '<' not in box[2] and '">' not in box[1], box)
        lab = await st("(() => { const l = document.querySelector('label[for=edZ]'); return [l.innerText, l.title]; })()")
        check("the stub's impedance is labelled Stub Z₀ impedance, with a tooltip saying whose it is",
              lab[0].startswith("Stub Z₀ impedance") and "own transmission line" in lab[1], lab)
        await pg.uncheck("#edEn")
        check("Enabled unticked: the stub stays but leaves the circuit",
              await st("__tdrState.elems.find(e => e.id === __tdrState.selId).enabled") is False)
        await pg.check("#edEn")
        hint = await pg.inner_text("#edHint")
        check("a 1 mohm open stub is flagged as a capacitor, not a short", "capacitor, not a short" in hint, hint)
        await pg.click("[data-end=short]")
        check("far end switches to Shorted", await st("__tdrState.elems.find(e => e.id === __tdrState.selId).end") == "short"
              and await pg.get_attribute("[data-end=short]", "aria-pressed") == "true")
        async with pg.expect_download() as dl_info:
            await pg.click("#projJson")
        wide_doc = json.loads(pathlib.Path(await (await dl_info.value).path()).read_text())
        check("project saves the flag, the short and the log view",
              wide_doc["params"]["extremeZ"] is True and wide_doc["params"]["zRx"] == 0.001 and wide_doc["view"]["log"] is True
              and any(e.get("end") == "short" for e in wide_doc["elements"]))
        await pg.click("#gear")
        await pg.uncheck("#optWide")
        check("turning it off brings values back in range",
              await st("[__tdrState.P.extremeZ, __tdrState.P.zRx, __tdrState.elems.find(e => e.type === 'stub').stubZ]") == [False, 10, 20]
              and "Undo restores" in await pg.inner_text("#projStatus"))
        await pg.keyboard.press("Escape")
        await pg.click("#undo")
        check("undo restores the wide range and its values",
              await st("[__tdrState.P.extremeZ, __tdrState.P.zRx]") == [True, 0.001] and await pg.is_visible("#rxShort"))
        tmp.write_text(json.dumps(wide_doc))
        await pg.select_option("#preset", label="Clean 50 Ω line")
        await pg.set_input_files("#projFile", str(tmp))
        await pg.wait_for_timeout(150)
        check("opening a wide project turns the range and log view back on",
              await st("[__tdrState.P.extremeZ, __tdrState.P.zRx, __tdrState.zLog]") == [True, 0.001, True])
        tmp.unlink()

        # ---- privacy: the page made no requests beyond its own file ----
        outside = [u for u in requests if not u.startswith(("file://", "data:", "blob:"))]
        check("no network requests during the whole session", not outside, outside[:5])
        check("no console or page errors", not errors, errors)
        blocked = await pg.evaluate("fetch('https://example.com/x').then(() => 'sent', () => 'blocked')")
        check("CSP makes the browser block a deliberate fetch", blocked == "blocked")
        await browser.close()


async def claude_host():
    """The artifact build inside claude.ai: Save goes through the platform's downloads dialog."""
    async with async_playwright() as p:
        browser = await p.chromium.launch(executable_path=os.environ.get("CHROME") or None, args=["--no-sandbox"])
        frag = (ROOT / "dist" / "tdr-painter.artifact.html").read_text()
        page_file = ROOT / "test" / "_artifact_host.html"
        page_file.write_text('<!doctype html><html><head><meta charset="utf-8"></head><body>' + frag + '</body></html>')
        for mode in ("granted", "absent"):
            pg = await browser.new_page()
            await pg.add_init_script("""
              window.__saves = [];
              window.claude = { use: async (name) => (name === 'downloads' && '%s' === 'granted')
                ? { save: async (r) => { window.__saves.push(r); return { status: 'saved' }; } } : null };
            """ % mode)
            await pg.goto(page_file.as_uri())
            await pg.wait_for_timeout(300)
            await pg.fill("#projName", "In claude")
            await pg.click("#projSave")
            await pg.wait_for_timeout(150)
            if mode == "granted":
                saves = await pg.evaluate("window.__saves.map(s => [s.filename, String.fromCharCode(...new Uint8Array(s.data.buffer || s.data).slice(0, 2))])")
                check("claude.ai: .tdrp.zip goes to the platform dialog", saves == [["In claude.tdrp.zip", "PK"]], saves)
                await pg.click("#projJson")
                await pg.wait_for_timeout(150)
                last = await pg.evaluate("(() => { const s = window.__saves[window.__saves.length - 1]; return [s.filename, JSON.parse(s.data).format]; })()")
                check("claude.ai: Export JSON goes to the platform dialog", last == ["In claude.json", "tdr-painter-project"], last)
                await pg.click("#saveS2p")
                await pg.wait_for_timeout(150)
                last = await pg.evaluate("(() => { const s = window.__saves[window.__saves.length - 1]; return [s.filename, String(s.data).slice(0, 13)]; })()")
                check("claude.ai: the Touchstone file goes to the platform dialog as .s2p.txt", last == ["In claude.s2p.txt", "! TDR Painter"], last)
            else:
                shown = await pg.is_visible("#projFallback")
                text = await pg.input_value("#projFallbackText")
                check("claude.ai without downloads: copyable fallback", shown and json.loads(text)["name"] == "In claude")
                await pg.click("#saveS2p")
                await pg.wait_for_timeout(150)
                check("claude.ai without downloads: the Touchstone text is shown to copy",
                      await pg.is_visible("#s2pbox") and (await pg.input_value("#s2pbox")).startswith("! TDR Painter"))
            await pg.close()
        page_file.unlink()
        await browser.close()


async def themes():
    """Sun/moon button beside the gear: light and dark systems, a system change, and a host page that sets data-theme."""
    theme = ("[document.documentElement.getAttribute('data-theme'), getComputedStyle(document.body).backgroundColor, "
             "document.querySelector('#themeBtn').getAttribute('aria-label'), document.querySelector('#themeBtn').title, "
             "getComputedStyle(document.querySelector('#themeBtn .ic-sun')).display !== 'none', "
             "getComputedStyle(document.querySelector('#themeBtn .ic-moon')).display !== 'none']")
    light, dark = "rgb(242, 244, 247)", "rgb(14, 17, 22)"
    to_dark = ["Switch to dark mode", "Switch to dark mode", False, True]     # light shown: moon, "Switch to dark mode"
    to_light = ["Switch to light mode", "Switch to light mode", True, False]  # dark shown: sun, "Switch to light mode"
    async with async_playwright() as p:
        browser = await p.chromium.launch(executable_path=os.environ.get("CHROME") or None, args=["--no-sandbox"])

        pg = await browser.new_page(color_scheme="light")
        await pg.goto((ROOT / "dist" / "index.html").as_uri())
        await pg.wait_for_timeout(200)
        check("header: project row holds the name, Open and Save icons, Export JSON, theme and settings; Example has its own row",
              await pg.evaluate("[...document.querySelectorAll('.toprow button, .toprow input[type=text]')].map(e => e.id)") == ["projName", "projOpen", "projSave", "projJson", "themeBtn", "gear"]
              and await pg.evaluate("!!document.querySelector('.exrow #preset')")
              and await pg.evaluate("[document.querySelector('#projOpen').getAttribute('aria-label'), document.querySelector('#projSave').getAttribute('aria-label')]") == ["Open a project", "Save the project"])
        check("JSON export: floppy icon and the word JSON; Undo: an arrow icon; Reset profile: red (danger)",
              await pg.evaluate("[document.querySelector('#projJson').textContent.trim(), !!document.querySelector('#projJson svg'), document.querySelector('#projJson').getAttribute('aria-label'), !!document.querySelector('#undo svg'), document.querySelector('#undo').getAttribute('aria-label'), document.querySelector('#resetProf').classList.contains('danger')]")
              == ["JSON", True, "Export JSON", True, "Undo", True])
        check("project field and example menu line up",
              await pg.evaluate("Math.abs(document.querySelector('#projName').getBoundingClientRect().left - document.querySelector('#preset').getBoundingClientRect().left)") < 1)
        check("theme button sits right before the gear",
              await pg.evaluate("document.querySelector('#themeBtn').nextElementSibling.id") == "gear")
        check("system light: light palette, moon, 'Switch to dark mode'", await pg.evaluate(theme) == [None, light] + to_dark, await pg.evaluate(theme))
        await pg.click("#themeBtn")
        check("click: dark palette, sun, 'Switch to light mode'", await pg.evaluate(theme) == ["dark", dark] + to_light, await pg.evaluate(theme))
        await pg.click("#themeBtn")
        check("click back to the system's light removes the override", await pg.evaluate(theme) == [None, light] + to_dark, await pg.evaluate(theme))
        await pg.emulate_media(color_scheme="dark")
        await pg.wait_for_timeout(50)
        check("with no override, a system switch to dark is followed (palette and icon)",
              await pg.evaluate(theme) == [None, dark] + to_light, await pg.evaluate(theme))
        await pg.focus("#themeBtn"); await pg.keyboard.press("Enter")
        check("keyboard: Enter on the button switches to light", await pg.evaluate(theme) == ["light", light] + to_dark, await pg.evaluate(theme))
        await pg.close()

        frag = (ROOT / "dist" / "tdr-painter.artifact.html").read_text()
        page_file = ROOT / "test" / "_artifact_host.html"
        page_file.write_text('<!doctype html><html data-theme="dark"><head><meta charset="utf-8"></head><body>' + frag + '</body></html>')
        pg = await browser.new_page(color_scheme="light")
        await pg.goto(page_file.as_uri())
        await pg.wait_for_timeout(200)
        check("host dark: the button follows the host", await pg.evaluate(theme) == ["dark", dark] + to_light, await pg.evaluate(theme))
        await pg.click("#themeBtn")
        check("host dark: click gives light", await pg.evaluate(theme) == ["light", light] + to_dark, await pg.evaluate(theme))
        await pg.click("#themeBtn")
        check("host dark: click back restores the host's dark", await pg.evaluate(theme) == ["dark", dark] + to_light, await pg.evaluate(theme))
        await pg.click("#themeBtn")
        await pg.evaluate("document.documentElement.setAttribute('data-theme', 'dark')")
        await pg.wait_for_timeout(50)
        check("a later host change wins and the button follows", await pg.evaluate(theme) == ["dark", dark] + to_light, await pg.evaluate(theme))
        page_file.unlink()
        await browser.close()


async def narrow():
    """No horizontal scrolling on phones, with the longest example name selected."""
    async with async_playwright() as p:
        browser = await p.chromium.launch(executable_path=os.environ.get("CHROME") or None, args=["--no-sandbox"])
        for w in (320, 390):
            pg = await browser.new_page(viewport={"width": w, "height": 700})
            await pg.goto((ROOT / "dist" / "index.html").as_uri())
            longest = await pg.evaluate("[...document.querySelectorAll('#preset option')].reduce((a, o) => o.textContent.length > a.length ? o.textContent : a, '')")
            await pg.select_option("#preset", label=longest)
            await pg.wait_for_timeout(100)
            sw, cw = await pg.evaluate("[document.documentElement.scrollWidth, document.documentElement.clientWidth]")
            check(f"{w} px wide: no horizontal scroll", sw <= cw, f"scrollWidth {sw}, clientWidth {cw}, '{longest}'")
            await pg.close()
        await browser.close()


asyncio.run(main())
asyncio.run(claude_host())
asyncio.run(themes())
async def compact_layout():
    """Compact layout: on by default under 900 px of window height, follows the window until the user picks."""
    probe = ("[document.documentElement.classList.contains('compact'), document.querySelector('#optCompact').checked, "
             "Math.round(document.querySelector('#tdr').getBoundingClientRect().height), Math.round(document.querySelector('#cIL').getBoundingClientRect().height), "
             "Math.round(document.querySelector('#cIL').getBoundingClientRect().bottom - document.querySelector('.memrow').getBoundingClientRect().top)]")
    async with async_playwright() as p:
        browser = await p.chromium.launch(executable_path=os.environ.get("CHROME") or None, args=["--no-sandbox"])
        pg = await browser.new_page(viewport={"width": 1440, "height": 800})
        await pg.goto((ROOT / "dist" / "index.html").as_uri())
        await pg.wait_for_timeout(200)
        v = await pg.evaluate(probe)
        check("800 px tall window: compact by default, TDR 290 px, plots 160 px", v[:4] == [True, True, 290, 160], v)
        # 659 px in v0.8.9; the TDR Canvas title row (v0.8.10) adds 24 px of content, not padding.
        check("compact: memory buttons to the bottom of the insertion-loss plot fit in 690 px", v[4] <= 690, v[4])
        fonts = "[...document.querySelectorAll('h1, .dek, button, select, input[type=text], .label-sm, .card h3, .group h2, .legend, .readout, .exnote p')].map(e => getComputedStyle(e).fontSize).join()"
        f_compact = await pg.evaluate(fonts)
        await pg.click("#gear"); await pg.click("#optCompact")
        check("compact changes no font size", await pg.evaluate(fonts) == f_compact)
        v = await pg.evaluate(probe)
        check("unticking Compact layout restores the normal sizes", v[:4] == [False, False, 340, 190], v)
        await pg.set_viewport_size({"width": 1440, "height": 700})
        await pg.wait_for_timeout(100)
        check("after the user picks, a window resize does not override it", (await pg.evaluate(probe))[0] is False)
        await pg.close()
        pg = await browser.new_page(viewport={"width": 1440, "height": 1000})
        await pg.goto((ROOT / "dist" / "index.html").as_uri())
        await pg.wait_for_timeout(200)
        check("1000 px tall window: normal layout by default", (await pg.evaluate(probe))[:3] == [False, False, 340])
        await pg.set_viewport_size({"width": 1440, "height": 780})
        await pg.wait_for_timeout(100)
        check("until the user picks, shrinking the window turns compact on", (await pg.evaluate(probe))[:3] == [True, True, 290])
        await pg.close()
        ctx = await browser.new_context(viewport={"width": 390, "height": 760}, has_touch=True, is_mobile=True)
        pg = await ctx.new_page()
        await pg.goto((ROOT / "dist" / "index.html").as_uri())
        await pg.wait_for_timeout(200)
        check("touch screen in a short window: compact stays off by default", await pg.evaluate("document.documentElement.classList.contains('compact')") is False)
        await ctx.close()
        await browser.close()


asyncio.run(narrow())
asyncio.run(compact_layout())
print("\nALL PASS" if not fails else f"\n{len(fails)} FAILED")
sys.exit(1 if fails else 0)
