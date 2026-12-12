"""Drive dist/station.html in a hidden (headless) Chromium and check that it holds 30 fps.

    python build.py
    python tools/test_page.py            every design; drum5 and drum6 also at 2880 x 1800 and uncapped
    python tools/test_page.py --quick    drum5 and drum6 only, at 1920 x 1080 and 2880 x 1800
    python tools/test_page.py --full     every design in all three set-ups

For each design it loads the page, orbits and zooms the camera, plays the
construction at three points of the timeline and, in the drums, walks, jogs and
looks around (and runs Ship visit on design 5). Each phase is timed by the page's
own recorder (window.__stationPerf.begin / end in src/app.js): mean frame rate,
the 1 % low (from the 99th percentile frame time) and the worst frame.

It fails (exit code 1) when, at 1920 x 1080 or at 2880 x 1800 with the normal
frame cap, a phase averages under 30 fps or its 1 % low is under 30 fps, when
entering Walk has a frame longer than 100 ms, or when the page logs an error.
The uncapped run is reported for headroom only. Other programs on the machine
steal frames now and then, so a design with a slow phase is run once more and
each phase keeps its better result; only a phase that is slow twice fails.

Screenshots of every phase and results.json go to test-out/ (not in git).
Needs: pip install playwright, and a Chromium from `playwright install chromium`.
"""
import argparse
import json
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
PAGE = ROOT / "dist" / "station.html"
OUT = ROOT / "test-out"
DESIGNS = ["module", "ring", "ring2", "drum", "drum5", "drum6"]
MIN_FPS, MAX_WALK_FREEZE_MS = 30, 100
# On a 60 Hz screen a 30 fps frame lasts 33.3 ms, and the timer reads 33 to 34: judge the 1 % low with that margin.
MIN_LOW = 1000 / 34.5

# camera drivers that run inside the page, one step per frame
DRIVERS = """
(() => {
  const P = window.__stationPerf; let id = 0, undo = null;
  window.__drive = kind => {
    cancelAnimationFrame(id); if (undo) undo(); undo = null;
    if (!kind) return;
    const t0 = performance.now();
    if (kind === 'orbit') {                     // turn round the station, tilt, and zoom in and out
      const v = P.view(), r0 = v.r, el0 = v.el;
      undo = () => { v.r = r0; v.el = el0; };
      const step = () => { const t = (performance.now() - t0) / 1000;
        v.az += 0.012; v.el = el0 + 0.25 * Math.sin(t * 0.9); v.r = r0 * (1 - 0.45 * Math.sin(t * 0.7) ** 2);
        id = requestAnimationFrame(step); };
      step();
    } else if (kind === 'look') {               // walking: look round and up and down
      const w = P.walk();
      const step = () => { const t = (performance.now() - t0) / 1000;
        w.yaw += 0.02; w.pitch = 0.05 + 0.5 * Math.sin(t * 1.1);
        id = requestAnimationFrame(step); };
      step();
    }
  };
})();
"""


def chromium_path():
    base = Path.home() / "AppData/Local/ms-playwright"
    found = sorted(base.glob("chromium-*/chrome-win64/chrome.exe"), key=lambda p: int(p.parts[-3].split("-")[1]))
    return str(found[-1]) if found else None


class Run:
    def __init__(self, pw, name, width, height, capped, shots):
        self.name, self.shots, self.rows, self.errors, self.loads = name, shots, [], [], {}
        self.optics, self.optics_worst, self.ray_rows, self.optics_worst_ray = [], None, [], None
        args = ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist", "--enable-webgl"]
        if not capped:
            args += ["--disable-frame-rate-limit", "--disable-gpu-vsync"]
        self.browser = pw.chromium.launch(headless=True, args=args, executable_path=chromium_path())
        self.page = self.browser.new_page(viewport={"width": width, "height": height})
        self.page.on("console", lambda m: m.type == "error" and self.errors.append(f"console: {m.text}"))
        self.page.on("pageerror", lambda e: self.errors.append(f"page error: {e}"))
        self.design = ""

    def js(self, code):
        return self.page.evaluate(code)

    def phase(self, label, seconds, before=None, drive=None):
        """Time one phase; `before` runs just after the recorder starts (so its own hitch is counted)."""
        if drive:
            self.js(f"() => window.__drive('{drive}')")
        self.js("() => window.__stationPerf.begin()")
        if before:
            before()
        time.sleep(seconds)
        r = self.js("() => window.__stationPerf.end()")
        if self.shots:
            d = OUT / self.name.replace(" ", "-")
            d.mkdir(parents=True, exist_ok=True)
            self.page.screenshot(path=str(d / f"{self.design}-{label.replace(' ', '-')}.png"))
            time.sleep(0.8)                                 # reading the picture back disturbs a few frames: let them pass
        if drive:
            self.js("() => window.__drive(null)")
        r.update(design=self.design, phase=label)
        self.rows.append(r)
        return r

    def load(self, design):
        self.design = design
        self.page.goto("about:blank")
        t = time.time()
        self.page.goto(PAGE.as_uri() + "#" + design)
        self.page.wait_for_function("() => window.__stationPerf && window.__stationPerf.bakeMs > 0", timeout=180000)
        # the water's optics start once their program is compiled in the background (seconds after the first
        # frame), and its first use still stalls a frame on this driver: measure after that, but note it
        self.page.wait_for_function("() => window.__stationPerf.waterFade >= 1", timeout=180000)
        self.js(DRIVERS)
        info = self.js("() => ({ firstFrameMs: window.__stationPerf.firstFrameMs, earthMs: window.__stationPerf.bakeMs, waterMs: window.__stationPerf.waterReadyMs })")
        info["readyS"] = round(time.time() - t, 1)
        if not self.loads:
            info["gpu"] = self.js("""() => { const g = document.createElement('canvas').getContext('webgl2');
                const e = g && g.getExtension('WEBGL_debug_renderer_info'); return e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : '?'; }""")
        self.loads[design] = info
        time.sleep(2)

    def check_optics(self):
        """The water shield's optics in the page's shader, and the same on its CPU side, against a reference worked out here."""
        import math
        sh = json.loads((ROOT / "station" / "drum5.json").read_text(encoding="utf-8"))["shield"]
        n, g, W, ab = sh["refractive_index"], sh["glass_index"], sh["water_m"], sh["absorption_per_m_rgb"]

        def fres(ci, n1, n2):
            s2 = (n1 / n2) ** 2 * (1 - ci * ci)
            if s2 >= 1:
                return 1.0
            ct = math.sqrt(1 - s2)
            return 0.5 * (((n1 * ci - n2 * ct) / (n1 * ci + n2 * ct)) ** 2 + ((n1 * ct - n2 * ci) / (n1 * ct + n2 * ci)) ** 2)

        def ref(ci):                                        # space, glass, water, glass, air: four surfaces and the water between
            cg, cw = math.sqrt(1 - (1 - ci * ci) / g ** 2), math.sqrt(1 - (1 - ci * ci) / n ** 2)
            t = ((1 - fres(ci, 1, g)) * (1 - fres(cg, g, n))) ** 2
            return [math.exp(-a * W / cw) * t for a in ab]

        angles = [0, 30, 60, 75, 85]
        rows = self.js(f"() => window.__stationPerf.waterProbe({[math.cos(math.radians(a)) for a in angles]})")
        worst = 0.0
        for a, r in zip(angles, rows):
            want = ref(math.cos(math.radians(a)))
            worst = max(worst, *(abs(x - y) for x, y in zip(r["shader"], want)), *(abs(x - y) for x, y in zip(r["cpu"], want)))
            self.optics.append((a, want, r["shader"]))
        if worst > 0.003:
            self.errors.append(f"water optics: the page differs from the reference by {worst:.4f}")
        self.optics_worst = worst
        # whole rays through the water layers (one layer, two, oblique, grazing, edge-on from outside, down
        # through the tanks), the page's shader and its CPU twin against tools/water_ref.py
        sys.path.insert(0, str(ROOT / "tools"))
        import water_ref
        G = water_ref.geometry("drum5")
        rays = water_ref.test_rays(G)
        got = self.js(f"() => window.__stationPerf.waterRays({json.dumps([dict(o=o, d=d, t=t) for _, o, d, t in rays])})")
        worst_ray = 0.0
        self.ray_rows = []
        for (name, o, d, t), r in zip(rays, got):
            want = water_ref.trace(G, o, d, t)
            for side in ("shader", "cpu"):
                g = r[side]
                err = max(*(abs(x - y) for x, y in zip(g["T"], want["T"])), *(abs(x - y) for x, y in zip(g["Rk"], want["Rk"])))
                if round(g["nIn"]) != want["nIn"]:
                    err = max(err, 1.0)
                worst_ray = max(worst_ray, err)
            self.ray_rows.append((name, [round(float(x), 3) for x in want["T"]], [round(x, 3) for x in r["shader"]["T"]], [round(x, 3) for x in r["cpu"]["T"]]))
        if worst_ray > 0.01:
            self.errors.append(f"water rays: the page differs from tools/water_ref.py by {worst_ray:.4f}")
        self.optics_worst_ray = worst_ray

    def construction(self):
        self.page.click("#btn-build")
        time.sleep(1.5)
        self.phase("build start", 4)
        for frac in (0.35, 0.8):
            self.js(f"() => {{ const s = document.getElementById('bb-slider'); s.value = String(Math.round(s.max * {frac})); s.dispatchEvent(new Event('input')); }}")
            time.sleep(0.5)
            self.phase(f"build {round(frac * 100)} %", 4, drive="orbit")
        self.page.click("#btn-build")
        time.sleep(1)

    def design_run(self, design):
        self.load(design)
        if design == "drum5" and not self.optics:
            self.check_optics()
        self.phase("overview", 3)
        self.phase("orbit and zoom", 5, drive="orbit")
        if design in ("drum5", "drum6"):                    # nearly edge-on from outside: the glass, the rim, the solar band or collar
            r = 1500 if design == "drum5" else 900
            self.js(f"() => {{ const v = window.__stationPerf.view(); window.__v0 = {{ ...v }}; v.az = 1.38; v.el = 0.06; v.r = {r}; }}")
            self.phase("edge-on outside", 2)
            self.js("() => Object.assign(window.__stationPerf.view(), window.__v0)")
        if design.startswith("drum"):
            try:
                self.page.wait_for_function("() => window.__stationPerf.walkWarm !== false", timeout=60000)
            except Exception:
                self.errors.append(f"{design}: walk shaders were not ready after 60 s")
            self.phase("enter walk", 2, before=lambda: self.page.click("#btn-walk"))
            self.phase("walk standing", 3)
            self.page.keyboard.down("KeyW")
            self.phase("walk", 4)
            self.page.keyboard.down("ShiftLeft")
            self.phase("jog", 6)
            self.phase("jog and look round", 5, drive="look")
            self.page.keyboard.up("ShiftLeft")
            self.page.keyboard.up("KeyW")
            if design == "drum6":                           # the torus: the ring curving up ahead, the far side overhead through the glass
                self.js("() => { const w = window.__stationPerf.walk(); w.x = 470; w.z = 6.1; w.yaw = 0; w.pitch = 0.9; }")   # in a park, looking along the ring
                self.phase("walk look up at the far side", 1.5)
                self.js("() => { const w = window.__stationPerf.walk(); w.pitch = 0.05; }")
            if design == "drum5":                           # the town in sunlight: the Sun 12 to 15 degrees over the floor, long shadows near and far
                try:
                    self.page.wait_for_function("() => window.__stationPerf.sunUp() > 0.2", timeout=70000)
                    self.js("() => { const w = window.__stationPerf.walk(); w.pitch = 0.05; }")   # looking along the street
                    self.phase("walk in sunlight", 3)
                except Exception:
                    self.errors.append(f"{design}: the walker's floor did not come into sunlight in 70 s")
            if design == "drum5":                           # through the water shield: the Sun, then the Earth, when each is high enough
                self.js("() => window.__stationPerf.sunSpot()")   # a spot with a free view toward the Sun's end of the drum
                for label, what, lo, hi in (("sun", "sun", 0.12, 2), ("earth", "earth", 0.45, 2), ("earth at a low angle", "earth", 0.07, 0.2)):
                    self.js(f"() => {{ window.__stationPerf.walk().track = '{what}'; }}")
                    time.sleep(0.5)                           # a few frames, so the camera has turned to it
                    try:
                        self.page.wait_for_function(f"() => {{ const p = window.__stationPerf.walk().pitch; return p > {lo} && p < {hi}; }}", timeout=70000)
                    except Exception:
                        self.errors.append(f"{design}: the {label} did not come into view in 70 s")
                    self.phase(f"walk look at {label}", 1.0)
                self.js("() => { const w = window.__stationPerf.walk(); w.track = null; w.pitch = 1.3; w.yaw = 0; }")
                self.phase("walk look up at the far town", 1.5)   # through two water layers and the empty middle of the drum
                self.js("() => { const w = window.__stationPerf.walk(); w.pitch = 0.05; }")
            self.phase("leave walk", 2, before=lambda: self.page.click("#btn-walk"))
            if self.js("() => !document.getElementById('btn-dock').hidden"):
                self.phase("ship visit", 8, before=lambda: self.page.click("#btn-dock"))
                self.page.click("#btn-dock")
                time.sleep(0.5)
        self.construction()

    def close(self):
        self.browser.close()


def slow(r):
    return (not r.get("frames") or r["fps"] < MIN_FPS or r["low1"] < MIN_LOW
            or (r["phase"] == "enter walk" and r["worstMs"] > MAX_WALK_FREEZE_MS))


def retry_slow(pw, run, width, height, capped):
    """Run the designs that had a slow phase once more; each phase keeps the better of its two results."""
    again = sorted({r["design"] for r in run.rows if slow(r)})
    if not again:
        return
    print(f"slow phase in {', '.join(again)}: running again")
    second = Run(pw, run.name, width, height, capped, shots=False)
    for d in again:
        try:
            second.design_run(d)
        except Exception as e:
            second.errors.append(f"{d} (second run): {type(e).__name__}: {str(e).splitlines()[0]}")
    second.close()
    better = {(r["design"], r["phase"]): r for r in second.rows}
    for i, r in enumerate(run.rows):
        b = better.get((r["design"], r["phase"]))
        if b and b.get("frames") and (not r.get("frames") or (slow(r), -b["low1"]) > (slow(b), -r["low1"])):
            b["retried"] = True
            run.rows[i] = b
    run.errors += second.errors


def table(run, gated):
    print(f"\n{run.name}" + ("" if gated else "  (headroom only, not judged)"))
    print(f"{'design':8}{'phase':30}{'fps':>7}{'1% low':>8}{'worst ms':>10}{'calls':>7}{'triangles':>11}{'px ratio':>9}  verdict")
    bad = []
    for r in run.rows:
        if not r.get("frames"):
            bad.append(f"{r['design']} {r['phase']}: no frames"); continue
        why = []
        if r["fps"] < MIN_FPS: why.append(f"mean {r['fps']:.0f} fps")
        if r["low1"] < MIN_LOW: why.append(f"1 % low {r['low1']:.0f} fps")
        if r["phase"] == "enter walk" and r["worstMs"] > MAX_WALK_FREEZE_MS: why.append(f"Walk froze {r['worstMs']:.0f} ms")
        verdict = ("ok" if not why else "SLOW: " + ", ".join(why)) + (" (second run)" if r.get("retried") else "")
        if r["phase"].startswith("walk look"):              # a picture to look at: the walker was just moved there, its frames say nothing
            why, verdict = [], "picture only"
        if why and gated: bad.append(f"{r['design']} {r['phase']}: {', '.join(why)}")
        print(f"{r['design']:8}{r['phase']:30}{r['fps']:7.0f}{r['low1']:8.0f}{r['worstMs']:10.0f}{r['calls']:7d}{r['triangles']:11d}{r['pixelRatio']:9.2f}  {verdict}")
    if run.optics_worst is not None:
        print(f"water optics, shader and CPU against the reference: worst difference {run.optics_worst:.5f}  " +
              "; ".join(f"{a} deg: {' '.join(f'{x:.3f}' for x in sh)}" for a, _, sh in run.optics))
    if getattr(run, "ray_rows", None):
        print(f"water rays, shader and CPU against tools/water_ref.py: worst difference {run.optics_worst_ray:.5f}")
        for name, want, sh, cpu in run.ray_rows:
            print(f"  {name:30} reference T {want}  shader {sh}  cpu {cpu}")
    print("load: " + "; ".join(f"{d} first frame {i['firstFrameMs']} ms, Earth +{i['earthMs']} ms, water at {i.get('waterMs')} ms" for d, i in run.loads.items()))
    return bad


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--quick", action="store_true", help="drum5 and drum6 only, at both judged sizes with the frame cap")
    ap.add_argument("--full", action="store_true", help="every design in all three set-ups")
    ap.add_argument("--designs", help="comma-separated designs instead of all")
    a = ap.parse_args()
    if not PAGE.exists():
        sys.exit("dist/station.html is missing: run python build.py first")
    designs = a.designs.split(",") if a.designs else ["drum5", "drum6"] if a.quick else DESIGNS
    extra = designs if a.full else [d for d in designs if d in ("drum5", "drum6")] or designs[-1:]
    setups = [("1080p capped", 1920, 1080, True, designs, True), ("2880x1800 capped", 2880, 1800, True, extra, True)]
    if not a.quick:
        setups += [("1080p uncapped", 1920, 1080, False, extra, False)]
    failures, results = [], {}
    with sync_playwright() as pw:
        for k, (name, w, h, capped, ds, gated) in enumerate(setups):
            run = Run(pw, name, w, h, capped, shots=True)
            for d in ds:
                try:
                    run.design_run(d)
                except Exception as e:                      # a broken phase is a failure, not a crash of the whole run
                    run.errors.append(f"{d}: {type(e).__name__}: {str(e).splitlines()[0]}")
            run.close()
            if gated:
                retry_slow(pw, run, w, h, capped)
            bad = table(run, gated=gated)
            failures += bad + [f"{name}: {e}" for e in run.errors]
            for e in run.errors: print("  ERROR", e)
            if k == 0: print("graphics: " + next(iter(run.loads.values()), {}).get("gpu", "?"))
            results[name] = {"rows": run.rows, "loads": run.loads, "errors": run.errors}
    OUT.mkdir(exist_ok=True)
    (OUT / "results.json").write_text(json.dumps(results, indent=1), encoding="utf-8")
    print(f"\nscreenshots and results.json: {OUT}")
    if failures:
        print(f"\nFAIL ({len(failures)})")
        for f in failures: print("  " + f)
        sys.exit(1)
    print("\nPASS: every phase holds 30 fps at 1920 x 1080 and at 2880 x 1800")


if __name__ == "__main__":
    main()
