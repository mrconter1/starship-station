"""Check the construction physics in the page against hand calculations (item D, 2026-12-13).

    python build.py && python tools/check_build_physics.py

Opens dist/station.html headless (the same Chromium as tools/test_page.py) and compares:
- the solar-cycle density: active at solar maximum (2025.0), quiet half a cycle later
- the sink rate at a moment of a drum's build: sqrt(mu a) rho Cd A/m from the page's own body (A, m) and
  this script's density at that date
- spin-up propellant for designs 5 and 6: I / R^2 (exp(w R / ve) - 1), I worked out here from the masses
  with simple radii (a few per cent apart from the page's finer sum is expected)
and prints the drag over each drum's build (sink rate early, with only the first floor panels up, and at the end).
"""
import json, math, sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
from test_page import chromium_path  # noqa: E402

LAUNCH = json.loads((ROOT / "station/launch.json").read_text(encoding="utf-8"))
BP = LAUNCH["build_physics"]
G0 = 9.80665
fails = []


def close(label, got, want, tol):
    err = abs(got - want) / max(abs(want), 1e-30)
    ok = err <= tol
    print(f"  {'ok  ' if ok else 'FAIL'} {label}: page {got:.6g}, hand {want:.6g} ({100 * err:.2f} %, allowed {100 * tol:.1f} %)")
    if not ok:
        fails.append(label)


def rho_hand(year, orbit):
    q, a = orbit["density_kg_m3"]["quiet"], orbit["density_kg_m3"]["active"]
    s = 0.5 * (1 + math.cos(2 * math.pi * (year - BP["solar_max_year"]) / BP["solar_cycle_years"]))
    return q * (a / q) ** s


def spin_hand(I, R, w):
    ve = BP["spinup_isp_s"] * G0
    return I / R ** 2 * (math.exp(w * R / ve) - 1)


with sync_playwright() as pw:
    b = pw.chromium.launch(headless=True, args=["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"], executable_path=chromium_path())
    page = b.new_page(viewport={"width": 1280, "height": 720})
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    for design in ["drum", "drum5", "drum6", "ring"]:
        page.goto("about:blank")
        page.goto((ROOT / "dist/station.html").as_uri() + "#" + design)
        page.wait_for_function("() => window.__stationPerf && window.__stationPerf.bakeMs > 0", timeout=180000)
        time.sleep(1)
        bp = page.evaluate("() => window.__stationPerf.buildPhysics()")
        orbit = next(o for o in LAUNCH["orbits"].values() if o["label"] == bp["orbit"])
        print(f"{design} ({bp['orbit']})")
        # the density curve at a maximum and a minimum, through the page's own calendar
        for year, want in ((2036.0, orbit["density_kg_m3"]["active"]), (2030.5, orbit["density_kg_m3"]["quiet"])):
            c = ((year - 1970) * 365.25 * 86400 * 1000 - bp["missionStart"]) / 1000
            if c > 0:
                close(f"density in {year}", page.evaluate(f"() => window.__stationPerf.rhoAt({c})"), want, 1e-9)
        if design in ("drum", "drum5"):
            d = bp["drum"]["d"]
            rA = d["R"] - 4 * d["vaultR"] / (3 * math.pi)                      # air: centroid of a half disc
            rV = d["R"] - 2 * d["vaultR"] / math.pi                            # vault panes: centroid of a half circle's arc
            I = ((d["mass"] - d["vaultMass"]) * d["R"] ** 2 + d["vaultMass"] * rV ** 2 + d["airT"] * rA ** 2) * 1000
            S = d.get("shield")
            if S:   # the shield and the sizing beyond the drawn parts (item E): floor water in its tanks, vault water at its radius, the rest at the floor
                I += (S["waterFloor"] * S["tankR"] ** 2 + S["waterVault"] * S["rVault"] ** 2 + (S["extraStruct"] + S["spares"]) * d["R"] ** 2) * 1000
            close("spin-up propellant", bp["drum"]["spin"], spin_hand(I, d["R"], d["w"]), 0.05)
        if design == "drum6":
            T = json.loads((ROOT / "station/drum6.json").read_text(encoding="utf-8"))
            RC, a = T["tube_centre_radius_m"], T["tube_radius_m"]
            I = T["total_t"] * 1000 * (RC ** 2 + 1.5 * a ** 2)                 # everything spread over the tube's surface
            close("spin-up propellant (thin-shell estimate)", bp["torus"]["spin"],
                  spin_hand(I, T["radius_m"], T["spin_rpm"] * 2 * math.pi / 60), 0.10)
        if design in ("drum", "drum5", "drum6", "ring"):
            page.click("#btn-build")
            page.wait_for_function("() => window.__stationPerf.build().tl", timeout=120000)
            tl_info = page.evaluate("""() => { const tl = window.__stationPerf.build().tl, A = tl.alt, segs = A.segs;
                const early = segs.find(s => s.area > 0) || segs[0], last = segs[segs.length - 1], cEnd = tl.cal(tl.total);
                return { early: { c: early.c, area: early.area, mass: early.mass, rate: A.rate(early.c), rho: window.__stationPerf.rhoAt(early.c) },
                         end: { c: cEnd, area: last.area, mass: last.mass, rate: A.rate(cEnd) }, boosts: A.boosts.length,
                         peak: segs.reduce((m, s) => Math.max(m, s.k * window.__stationPerf.rhoAt(s.c)), 0),
                         label: document.getElementById('bb-label') ? document.getElementById('bb-label').textContent : '' }; }""")
            e = tl_info["early"]
            k = math.sqrt(3.986004418e14 * bp["a"]) * bp["cd"] * e["area"] / max(1, e["mass"])
            close("sink rate early in the build", e["rate"], k * e["rho"], 1e-6)
            year = 1970 + (bp["missionStart"] / 1000 + tl_info["end"]["c"]) / (365.25 * 86400)
            print(f"  drag: {e['rate'] * 86400:.3g} m/day early ({e['area']:.0f} m2, {e['mass'] / 1000:.0f} t), "
                  f"{tl_info['end']['rate'] * 86400:.3g} m/day at the end ({tl_info['end']['area']:.0f} m2, {tl_info['end']['mass'] / 1000:.0f} t, year {year:.1f}); "
                  f"peak {tl_info['peak'] * 86400:.3g} m/day; {tl_info['boosts']} reboosts")
            print(f"  label: {tl_info['label'][:400]}")
            page.click("#btn-build")
        if bp.get("drum") and design in ("drum", "drum5"):
            x = bp["drum"]
            print(f"  budget: spin-up {x['spin'] / 1000:.0f} t, tugs {x['tug'] / 1000:.0f} t, trusses {x['truss'] / 1000:.0f} t, "
                  f"{x['launches']} launches; free berths would burn {x['freePerHour']:.0f} kg/h per parked ship")
        if design == "drum6":
            x = bp["torus"]
            print(f"  budget: spin-up {x['spin'] / 1000:.0f} t, tugs {x['tug'] / 1000:.0f} t ({x['trips']} trips, {x['perTrip']:.1f} kg each), "
                  f"trusses {x['truss'] / 1000:.0f} t, {x['launches']} launches, cost {', '.join(f'{k} ${v / 1e9:.1f} B' for k, v in x['cost'].items())}; "
                  f"free berths would burn {x['freePerHour']:.0f} kg/h per parked ship; masses counted {x['counted']:.0f} t")
    b.close()
    if errors:
        print("page errors:", errors[:5])
        fails.append("page errors")
print("PASS" if not fails else f"FAIL: {', '.join(fails)}")
sys.exit(1 if fails else 0)
