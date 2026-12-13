"""Check the shield, dose, debris and power numbers against hand calculations (item E, 2026-12-13).

    python sim/shield_power.py && python build.py && python tools/check_shield_power.py

By hand, from the drum data alone:
- design 5 (two sections): the vault is a half circle of radius a = 100 m standing on the floor line, so its
  area is 2 pi a (pi R - 2 a); the floor is 2 pi R x 200 m; water = area x thickness (the sim's polygon
  differs by its 2 m steps, so 1 % is allowed)
- the dose at 5 m and the thickness for an Earth-like 2.4 mSv/yr, from the two-part formula
- the solar collar: electricity / (1361 cos 31.6 x 0.30 x 0.90 x 0.85), width from the annulus
- debris: glass area x flux
And in the page (headless): the shield cargo plus the drawn parts and the air is the sized total plus a
year of spares, and its launches are that cargo at 40 t.
"""
import json, math, sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
from test_page import chromium_path  # noqa: E402

R5 = json.loads((ROOT / "sim/shield_power_results.json").read_text(encoding="utf-8"))
D5 = json.loads((ROOT / "station/drum5.json").read_text(encoding="utf-8"))
fails = []


def close(label, got, want, tol):
    err = abs(got - want) / max(abs(want), 1e-30)
    ok = err <= tol
    print(f"  {'ok  ' if ok else 'FAIL'} {label}: {got:.6g} against {want:.6g} by hand ({100 * err:.2f} %, allowed {100 * tol:.1f} %)")
    if not ok:
        fails.append(label)


print("By hand")
z = R5["drum5"]["2"]
R, a = D5["radius_m"], 100.0
area_v = 2 * math.pi * a * (math.pi * R - 2 * a)
area_f = 2 * math.pi * R * 200
close("design 5 vault area", z["area_vault_m2"], area_v, 0.01)
close("design 5 floor area", z["area_floor_m2"], area_f, 0.01)
close("design 5 water", z["water_t"], (area_v * z["water_vault_m"] + area_f * z["water_floor_m"]), 0.01)
close("design 5 total against sim/cradle.py's 'both' levers", z["total_t"] - sum(v for k, v in z["masses_t"].items() if k in (
    "solar collar (square, sunward end)", "radiator fins", "batteries (eclipse season)", "pumped heat loops in the floor water",
    "joints and seals")),   # added by sim/joints.py after the cradle levers were worked out
    json.loads((ROOT / "sim/cradle_results.json").read_text(encoding="utf-8"))["levers"]["both"]["total_t"]
    - json.loads((ROOT / "sim/cradle_results.json").read_text(encoding="utf-8"))["levers"]["both"]["masses_t"]["solar band"], 0.001)
dm = R5["dose_model"]
d5 = 150 * math.exp(-(5 - dm["X0_m"]) / dm["LT_m"]) + 150 * math.exp(-(5 - dm["X0_m"]) / dm["LG_m"])
close("dose behind 5 m, dawn-dusk orbit", R5["dose"]["sso700"]["mSv_per_year"]["5"], d5, 1e-9)
x = dm["X0_m"] + dm["LG_m"] * math.log(15 / 2.4)           # equatorial: GCR term only matters there
close("Earth-like thickness, equatorial 500 km (GCR term)", R5["dose"]["eleo500"]["for_earth_background_m"], x, 0.02)
pw = z["power"]
area = pw["electric_W"] / (1361 * math.cos(math.radians(31.6)) * 0.30 * 0.90 * 0.85)
close("design 5 collar area", pw["collar_area_m2"], area, 1e-6)
close("design 5 collar width", pw["collar_width_m"], math.sqrt(R**2 + area / math.pi) - R, 1e-6)
close("design 5 outer panes replaced a year", z["debris"]["outer_panes_replaced_per_year"], z["area_vault_m2"] * 1e-4, 1e-9)

print("In the page")
with sync_playwright() as pw_:
    b = pw_.chromium.launch(headless=True, args=["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"], executable_path=chromium_path())
    page = b.new_page(viewport={"width": 1280, "height": 720})
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    for design, n in (("drum", 1), ("drum5", 2)):
        page.goto("about:blank")
        page.goto((ROOT / "dist/station.html").as_uri() + "#" + design)
        page.wait_for_function("() => window.__stationPerf && window.__stationPerf.bakeMs > 0", timeout=180000)
        time.sleep(1)
        bp = page.evaluate("() => window.__stationPerf.buildPhysics()")
        d, S = bp["drum"]["d"], bp["drum"]["d"]["shield"]
        zz = R5[design][str(d["n"])]
        parts = d["mass"]
        close(f"{design}: parts + shield cargo + air = sized total + spares", parts + S["cargo"] + zz["air_t"], zz["total_t"] + zz["spares_first_year_t"], 1e-5)   # the json keeps 6 significant figures
        close(f"{design}: shield launches at 40 t", S["launches"], math.ceil(S["cargo"] / 40), 1e-9)
        txt = page.inner_text("#specs")
        for word in ("Radiation dose", "Debris", "Power", "Heat", "Shield and sizing"):
            if word not in txt:
                print(f"  FAIL {design}: '{word}' missing from the data panel"); fails.append(f"{design} panel {word}")
        print(f"  {design}: {[l for l in txt.splitlines() if l.startswith(('Mass', 'Launches', 'Radiation dose', 'Total'))][:4]}")
    page.goto("about:blank")
    page.goto((ROOT / "dist/station.html").as_uri() + "#drum6")
    page.wait_for_function("() => window.__stationPerf && window.__stationPerf.bakeMs > 0", timeout=180000)
    txt = page.inner_text("#specs")
    for word in ("Radiation dose", "Debris"):
        if word not in txt:
            print(f"  FAIL drum6: '{word}' missing from the data panel"); fails.append(f"drum6 panel {word}")
    b.close()
    if errors:
        print("page errors:", errors[:5]); fails.append("page errors")
print("PASS" if not fails else f"FAIL: {', '.join(fails)}")
sys.exit(1 if fails else 0)
