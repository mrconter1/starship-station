"""Shield, dose, debris, power and heat for the drums (designs 4 and 5) and the torus (design 6).

    python sim/shield_power.py      # prints the tables, writes sim/shield_power_results.json
                                    # and the "sized" blocks in station/drum.json, drum5.json, drum6.json

The author decided (2026-12-12): a 5 m water-equivalent radiation shield, always on, clear water
between two glass skins over the vault and in tanks under the floor; flat floor kept; solar
collar square to the axis at the sunward end; no reactors, no mirrors. This script:

1. Sizes designs 4 and 5 with the shield on, with the shell model of sim/cradle.py and its two
   weight levers (glass, hull and city counted toward the 5 m; hoop carbon at 800 MPa).
2. Puts every design through one dose model per orbit and shield thickness.
3. Puts every design through one debris and micrometeoroid model for the glass.
4. Puts every design through one power and heat model (the one sim/design6.py uses).
5. Prices launches (Starship V3 at 40 t, the assumed 18 m ship at 200 t) and hardware, and
   the build time at the pads' rates.

Concept level. The dose and debris numbers are anchored on published figures (sources in
SOURCES) with stated uncertainty, not run through OLTARIS, SPENVIS or ORDEM.
"""
import copy
import json
import math
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "sim"))
import cradle as C  # noqa: E402  (the shell model, materials and load cases)
import joints as J  # noqa: E402  (how the parts are joined, sim/joints.py)

G0 = 9.80665
SB = 5.670374e-8
S_SUN = 1361.0
LAUNCH = json.loads((ROOT / "station/launch.json").read_text(encoding="utf-8"))
COSTS = json.loads((ROOT / "station/costs.json").read_text(encoding="utf-8"))
D4F, D5F, D6F = (ROOT / "station/drum.json", ROOT / "station/drum5.json", ROOT / "station/drum6.json")
D4 = json.loads(D4F.read_text(encoding="utf-8"))
D5 = json.loads(D5F.read_text(encoding="utf-8"))
D6 = json.loads(D6F.read_text(encoding="utf-8"))
CITY4 = json.loads((ROOT / "station/city.json").read_text(encoding="utf-8"))
CITY5 = json.loads((ROOT / "station/city5.json").read_text(encoding="utf-8"))
SHIP18 = LAUNCH["vehicles"]["starship_18m"]
SSO = LAUNCH["orbits"]["sso"]
BP = LAUNCH["build_physics"]
OUT = {}

# ---------------------------------------------------------------------------
# 2. Dose: a two-part model per orbit, anchored on published figures
# ---------------------------------------------------------------------------
# Effective dose to a resident behind x metres of water equivalent (areal density / 1000 kg/m3):
#   dose(x) = T0 exp(-(x - X0) / LT) + G0 exp(-(x - X0) / LG)        for x >= X0
# T: trapped belt protons (South Atlantic Anomaly, inner belt). Soft spectrum: the protons that
#    matter have ranges of centimetres to tens of centimetres of water (100 MeV: 7.7 cm,
#    200 MeV: 26 cm), so they fall off fast: LT = 0.2 m.
# G: galactic cosmic rays and their secondaries. Hard: Earth's atmosphere (10 m of water
#    equivalent) brings the free-space GCR dose of about 500 mSv/yr down to about 0.3-0.5 mSv/yr
#    at high-latitude sea level, a factor of about 1,000 over 10 m, so LG = 10 / ln(1000) = 1.45 m;
#    1.5 m is used. Thin shields barely help (secondaries), which the exponential understates:
#    kept as a stated simplification.
# X0 = 0.15 m: the pressure wall and fittings the anchors were measured or modelled behind
#    (ISS modules about 10-20 g/cm2; Globus and Strout's "pressure vessel only").
X0, LT, LG = 0.15, 0.20, 1.50
ORBITS = {
    "sso700": {"label": "dawn-dusk sun-synchronous, 700 km, 98.2 deg (the drums' and the torus's orbit)",
               "T0": 150.0, "G0": 150.0,
               "basis": "No published figure for a resident behind a thin wall at 700 km SSO. Built from the ISS anchor: "
                        "the ISS (400 km, 51.6 deg) gives 0.2-0.5 mSv/day effective inside, about 110 mSv/yr, roughly half "
                        "trapped protons and half GCR. A polar orbit spends a third of each orbit at high latitude where the "
                        "geomagnetic cut-off is low, so GCR is about 2.5-3 times the ISS's (150); trapped protons in the SAA "
                        "rise steeply with height, about 2-3 times from 400 to 700 km (150). Factor 2 either way."},
    "eleo500": {"label": "equatorial, 500 km, 0-5 deg",
                "T0": 4.0, "G0": 15.0,
                "basis": "Globus and Strout (NSS Journal of Space Settlement 2017, OLTARIS runs) and Globus et al. (USU SmallSat, "
                         "ELEO): about 19 mSv/yr behind the pressure vessel alone at 500 km and about 5 deg, rising to 40 at "
                         "10 deg and 148 at 15 deg as the orbit starts to cross the South Atlantic Anomaly. Mostly GCR, "
                         "strongly cut by the equatorial geomagnetic cut-off (about 14 GV); split here 15 GCR, 4 trapped. "
                         "Factor 1.5 either way."},
    "leo28": {"label": "28.5 deg, 500 km (straight east from Florida)",
              "T0": 150.0, "G0": 50.0,
              "basis": "Between the two: Globus's 15 deg figure (148 mSv/yr) shows the SAA dominating once it is crossed; at "
                       "28.5 deg every day crosses it (Hubble, 540 km, 28.5 deg, is known for SAA passes). Trapped 150, "
                       "GCR 50 (cut-off about 10 GV, a third of the ISS's GCR). Factor 2 either way."},
}
THICK = [0.0, 1.0, 2.0, 3.0, 5.0]
EARTH_MSV = 2.4        # world average natural background, all sources (UNSCEAR); cosmic part at sea level about 0.4
WORKER_MSV = 20.0      # ICRP occupational limit, averaged over 5 years
UNCERT = {"sso700": 2.0, "eleo500": 1.5, "leo28": 2.0}


def dose(orbit, x):
    o = ORBITS[orbit]
    x = max(x, X0)
    return o["T0"] * math.exp(-(x - X0) / LT) + o["G0"] * math.exp(-(x - X0) / LG)


def thickness_for(orbit, target):
    lo, hi = X0, 20.0
    for _ in range(80):
        mid = (lo + hi) / 2
        if dose(orbit, mid) > target:
            lo = mid
        else:
            hi = mid
    return hi


# ---------------------------------------------------------------------------
# 3. Debris and micrometeoroids on the glass
# ---------------------------------------------------------------------------
# Cumulative flux of particles at least this size hitting a randomly oriented surface, per m2
# per year. ORDEM 3.1-class values read off published curves (orders of magnitude; ORDEM 3.2 and
# MASTER-8 put the 1 cm flux 3 to 5 times higher), micrometeoroids added (Grun model, about
# 1e-5 /m2/yr above 1 mm). The 700-850 km band is the most crowded in low orbit; an equatorial
# 500 km orbit sees only debris on crossing orbits and is about ten times cleaner.
FLUX = {
    "sso700": {"0.1 mm": 3e-2, "1 mm": 1e-3, "3 mm": 1e-4, "1 cm": 1e-5},
    "eleo500": {"0.1 mm": 5e-3, "1 mm": 1e-4, "3 mm": 1e-5, "1 cm": 1e-6},
}
FLUX_BASIS = ("ORDEM 3.1 (NASA/TP-20220004345) and the ORDEM 3.1 / MASTER-8 comparison (8th European Conference on Space "
              "Debris): read as orders of magnitude for a circular orbit near 700-800 km SSO; ORDEM 3.2 (2022) is 4-5 times higher "
              "at 3 mm and 1 cm, MASTER-8 3 times higher at 1 cm, so take the numbers as low by up to 5x. Equatorial 500 km "
              "about ten times lower (few crossing orbits, lower altitude). Micrometeoroids (Grun) add about 1e-5 /m2/yr above "
              "1 mm, included.")
PANE_M2 = 2.5 * 16.0
PANE_SKIN_T = PANE_M2 * (0.05 * 2500 + 4) / 1000      # one outer 50 mm pane with its frame, t


def debris(glass_m2, orbit):
    f = FLUX[orbit]
    hits = {k: glass_m2 * v for k, v in f.items()}
    # outer pane: a 1 mm particle at 10 km/s (70 J) craters the outer ply; from about 3 mm
    # (about 2 kJ) the 50 mm laminated pane cracks through and is replaced. 1 cm (about 75 kJ)
    # holes it: the cell's water boils into the hole and freezes over it, the water stops the
    # fragments within its first metre (a 5 m deep Whipple shield); the inner pane and the air are
    # untouched; a robot swaps the outer pane and tops up the cell.
    repl = hits["3 mm"]
    return {"hits_per_year": hits, "outer_panes_replaced_per_year": repl,
            "spares_t_per_year": repl * PANE_SKIN_T, "launches_per_year_v3": repl * PANE_SKIN_T / 40,
            "holed_cells_per_year": hits["1 cm"]}


# ---------------------------------------------------------------------------
# 4. Power and heat (the model of sim/design6.py, light_and_power)
# ---------------------------------------------------------------------------
T_ENERGY, T_VIS, FRES = 0.40, 0.75, 0.88        # 5 m of water: energy and visible; four surfaces
CELL_EFF, PACK, AGE = 0.30, 0.90, 0.85          # cells, packing, margin for ageing and storage
Q_SKIN = 0.9 * SB * 300**4 - 150.0               # one-sided radiator at 300 K, Earth's infrared and albedo on it
Q_FIN = 2 * 0.9 * SB * 300**4 - 250.0            # two-sided fins
FIN_KG_M2 = 8.0
BATT_WH_KG = 200.0                               # Li-ion pack level
ECLIPSE_MIN = SSO["eclipse"]["max_min"]
KW_DRUM = {"homes, life support, water, air": 4.0, "industry and workshops": 1.0}
KW_DRUM_FARM = {"the farm section's lamps (65 % of the diet, 45 m2 of crops a person)": 8.5 * 0.65}
OFF_DEG = {"equinox": 8.2, "December": 15.3, "June": 31.6}   # Sun from the axis (launch.json sso beta)


def drum_power(R, length, people, glass_m2, aperture_m2, floor_m2):
    """A drum: light comes in through the open end facing the Sun at 8 to 32 deg off the axis.
    On the floor (page's floorSunRow): S min(sin a / pi, R cos a / 2L), each spot lit half of every
    turn, here through 5 m of water (energy 0.40, four surfaces 0.88)."""
    floor_w = {k: S_SUN * min(math.sin(math.radians(a)) / math.pi, R * math.cos(math.radians(a)) / (2 * length)) * T_ENERGY * FRES
               for k, a in OFF_DEG.items()}
    floor_vis_share = T_VIS * FRES
    kw = dict(KW_DRUM)
    kw.update(KW_DRUM_FARM)
    p_el = sum(kw.values()) * people * 1e3
    cell = S_SUN * math.cos(math.radians(31.6)) * CELL_EFF * PACK   # worst month, square collar
    collar = p_el / (cell * AGE)
    w = math.sqrt(R**2 + collar / math.pi) - R
    # heat: sunlight on the floor, the electricity, and what the vault water absorbs beyond what its
    # own outer glass radiates (light enters through the vault, much of it leaves again through the
    # far half; the water absorbs 60 % of the energy on each pass, counted once on the aperture)
    into_floor = max(floor_w.values()) * floor_m2
    water_abs = S_SUN * math.cos(math.radians(8.2)) * aperture_m2 * FRES * (1 - T_ENERGY)
    glass_self = glass_m2 * 0.5 * (0.9 * SB * 300**4)       # outer skin, about half facing open sky
    residual = max(0.0, water_abs - glass_self)
    heat = into_floor + p_el + residual
    skin = 2 * math.pi * (R + 5.0) * length                   # outer skin of the floor tanks: pumped loops through the water
    fins = max(0.0, heat - skin * Q_SKIN) / Q_FIN
    batt_mwh = p_el * ECLIPSE_MIN / 60 / 0.8 / 1e6
    return {"floor_W_m2": floor_w, "floor_visible_share": floor_vis_share, "kW_per_person": kw, "electric_W": p_el,
            "collar_area_m2": collar, "collar_width_m": w, "collar_t": collar * 15 / 1000,
            "heat_W": heat, "sunlight_on_floor_W": into_floor, "vault_water_absorbs_W": water_abs,
            "vault_glass_radiates_W": glass_self, "radiator_skin_m2": skin, "radiator_skin_capacity_W": skin * Q_SKIN,
            "radiator_fins_m2": fins, "radiator_fins_t": fins * FIN_KG_M2 / 1000,
            "battery_MWh": batt_mwh, "battery_t": batt_mwh * 1e6 / BATT_WH_KG / 1000}


# ---------------------------------------------------------------------------
# 1. Sizing designs 4 and 5 with the shell model
# ---------------------------------------------------------------------------
def with_design(d, width):
    """Point sim/cradle.py's globals at another drum (radius, spin, width, city load)."""
    C.D = d
    C.R = d["radius_m"]
    C.OM = d["spin_rpm"] * 2 * math.pi / 60
    C.W_FLOOR = width
    C.CITY = d.get("city_load_kg_m2", 170)


def sized(d, width, rise, beam_corner):
    base = C.analyse(*C.shape_d(rise, width=width), beam_corner=beam_corner)
    floor_eq = (C.CITY + C.DECK + C.WEBS_FLOOR + base["masses_t"]["hull carbon (both skins, x1.5)"] * 1000 / max(1.0, base["area_city_m2"])) / 1000
    vault_eq = (C.GLASS + C.CELLS) / 1000
    a = C.analyse(*C.shape_d(rise, width=width), beam_corner=beam_corner, water_floor_m=5.0 - floor_eq,
                  water_vault_m=5.0 - vault_eq, sigma_hoop=800e6)
    import numpy as np
    P, lab, ds = a["P"], a["lab"], a["ds"]
    nxt = np.roll(np.arange(len(P)), -1)
    L = np.linalg.norm(P[nxt] - P, axis=1)
    rm = (P[:, 0] + P[nxt, 0]) / 2
    is_v = lab == "vault"
    area_v = float(np.sum(L * 2 * math.pi * rm * is_v))
    area_f = float(np.sum(L * 2 * math.pi * rm * ~is_v))
    r_vw = float(np.sum(L * rm * rm * is_v) / max(1e-9, np.sum(L * rm * is_v)))   # area-weighted radius of the vault water
    return {"base_total_t": base["total_t"], "masses_t": a["masses_t"], "structure_t": a["structure_t"], "water_t": a["water_t"],
            "water_floor_t": (5.0 - floor_eq) * area_f, "water_vault_t": (5.0 - vault_eq) * area_v,
            "air_t": a["air_t"], "city_t": a["city_t"], "total_t": a["total_t"], "area_floor_m2": area_f, "area_vault_m2": area_v,
            "water_floor_m": 5.0 - floor_eq, "water_vault_m": 5.0 - vault_eq, "r_vault_water_m": r_vw,
            "aperture_m2": a["aperture_m2"], "crown_r": a["crown_r"], "compression": a["compression"],
            "vault_hoop_cable_cm2_per_m": a["vault_hoop_cable_cm2_per_m"]}


def hub_spokes_t(d, n):
    """Design 4: the hub along the axis and lift-shaft spokes (the page's drumSpecs numbers)."""
    hub_len = n * d["section_length_m"] + 60
    hub = math.ceil(hub_len / 16) * 40
    spoke_len = d["radius_m"] - d["hub_radius_m"]
    nseg = math.ceil(spoke_len / 14.5)
    seg_t = spoke_len / nseg * 2 * math.pi * d["spoke_radius_m"] * 40 / 1000
    landings = len(CITY4.get("landings", [])) or 12
    return hub + nseg * seg_t * landings * n


def spin_up_t(I, R, w):
    ve = BP["spinup_isp_s"] * G0
    return I / R**2 * (math.exp(w * R / ve) - 1) / 1000


def costs(parts, launches_v3, launches_18m, d):
    out = {}
    for s in ("goal", "cheap", "realistic"):
        hw = (parts["structure_t"] * 1e3 * d["structure_usd_per_kg"][s] + parts["city_t"] * 1e3 * d["city_usd_per_kg"][s]
              + parts["water_t"] * 1e3 * 0.002 + 20 * COSTS["scenarios"][s]["tug_usd"])
        out[s] = {"hardware_usd": hw, "launch_usd_v3": COSTS["scenarios"][s]["launch_usd"], "launch_usd_18m": SHIP18["launch_usd"][s],
                  "total_usd_v3": hw + launches_v3 * COSTS["scenarios"][s]["launch_usd"],
                  "total_usd_18m": hw + launches_18m * SHIP18["launch_usd"][s]}
    return out


def drum_block(key, d, city, sections, rise_of, beam_corner_of):
    res = {}
    for n in sections:
        width = n * d["section_length_m"] if d["vault"].get("spans_drum") else d["section_length_m"]
        per = 1 if d["vault"].get("spans_drum") else n
        dd = copy.deepcopy(d)
        if "rim_berths" not in dd:
            dd["rim_berths"] = {"count": 0, "cradle_t": 0, "tank_t": 0}
        with_design(dd, width)
        s = sized(dd, width, rise_of(width), beam_corner_of(n))
        scale = per
        m = {k: v * scale for k, v in s["masses_t"].items()}
        m.pop("solar band", None)                      # replaced by the collar sized below
        people = city["population"] * n
        R, length = d["radius_m"], n * d["section_length_m"]
        area_v, area_f = s["area_vault_m2"] * scale, s["area_floor_m2"] * scale
        pw = drum_power(R, length, people, area_v, s["aperture_m2"], area_f)   # one aperture: the sections' vaults stand behind each other along the axis
        m["solar collar (square, sunward end)"] = pw["collar_t"]
        m["radiator fins"] = pw["radiator_fins_t"]
        m["batteries (eclipse season)"] = pw["battery_t"]
        m["pumped heat loops in the floor water"] = area_f * 0.5 / 1000      # 0.5 kg/m2 of loops, as design 6
        if key == "drum":
            m["hub and spokes"] = hub_spokes_t(d, n)
        jt = J.drum_joints(d, m, area_f, area_v, n)       # pinned and bolted hull seams, glazing, bladders, sockets (sim/joints.py)
        m["joints and seals"] = jt["mass_t"]
        structure = sum(m.values())
        water = s["water_t"] * scale
        city_t, air = s["city_t"] * scale, s["air_t"] * scale
        deb = debris(area_v, "sso700")
        spares_first_year = deb["spares_t_per_year"]
        total = structure + water + city_t + air
        # spin-up: everything at the floor's radius except the vault (water and glass) at its own radius
        w = d["spin_rpm"] * 2 * math.pi / 60
        r_v = s["r_vault_water_m"]
        vault_part = s["water_vault_t"] * scale + (m["vault glass and frames"] + m["vault cell walls"] + m["vault cables (meridional and hoop)"])
        I = ((total - vault_part) * R**2 + vault_part * r_v**2) * 1000
        spin_t = spin_up_t(I, R, w)
        cargo = total + spares_first_year
        l_v3 = math.ceil((cargo + spin_t) / SSO["pack_t"])
        l_18 = math.ceil((cargo + spin_t) / SHIP18["pack_sso_t"])
        rate_fl, rate_la = 0.8, 0.8 * (1 + LAUNCH["sites"]["louisiana"]["launches_per_window"])
        rate_18 = SHIP18["launches_per_day"] * 0.8
        cst = costs({"structure_t": structure, "city_t": city_t, "water_t": water}, l_v3, l_18, d)
        res[str(n)] = {
            "sections": n, "people": people, "masses_t": m, "structure_t": structure, "water_t": water,
            "water_floor_t": s["water_floor_t"] * scale, "water_vault_t": s["water_vault_t"] * scale,
            "water_floor_m": s["water_floor_m"], "water_vault_m": s["water_vault_m"], "r_vault_water_m": r_v,
            "city_t": city_t, "air_t": air, "total_t": total, "before_levers_t": s["base_total_t"] * scale,
            "area_floor_m2": area_f, "area_vault_m2": area_v,
            "spin_up_t": spin_t, "spares_first_year_t": spares_first_year,
            "launches": {"starship_v3": l_v3, "starship_18m": l_18},
            "build_days": {"v3_florida": l_v3 / rate_fl, "v3_with_louisiana": l_v3 / rate_la, "starship_18m_10_a_day": l_18 / rate_18},
            "costs_usd": cst, "power": pw, "debris": deb,
            "compression_MN_m": {k: v / 1e6 for k, v in s["compression"].items()},
            "vault_hoop_cable_cm2_per_m": s["vault_hoop_cable_cm2_per_m"],
            "joints": J.rnd(jt),
            "dose_mSv_per_year": {"value": dose("sso700", 5.0), "range": [dose("sso700", 5.0) / UNCERT["sso700"], dose("sso700", 5.0) * UNCERT["sso700"]]},
        }
        r = res[str(n)]
        print(f"{key} x{n}: total {total / 1e6:.2f} Mt (structure {structure / 1e3:,.0f} kt, water {water / 1e6:.2f} Mt "
              f"[{r['water_floor_m']:.2f} m floor, {r['water_vault_m']:.2f} m vault], city {city_t / 1e3:,.0f} kt, air {air / 1e3:,.0f} kt); "
              f"spin-up {spin_t / 1e3:,.0f} kt; launches V3 {l_v3:,} / 18 m {l_18:,}; "
              f"build {r['build_days']['v3_florida'] / 365.25:.0f} y FL, {r['build_days']['v3_with_louisiana'] / 365.25:.1f} y FL+LA, "
              f"{r['build_days']['starship_18m_10_a_day'] / 365.25:.1f} y 18 m; realistic ${cst['realistic']['total_usd_v3'] / 1e12:.2f} T V3, "
              f"${cst['realistic']['total_usd_18m'] / 1e12:.2f} T 18 m")
        print(f"   power {pw['electric_W'] / 1e6:.1f} MW, collar {pw['collar_area_m2']:,.0f} m2 ({pw['collar_width_m']:.0f} m wide), "
              f"heat {pw['heat_W'] / 1e6:.0f} MW, skin radiator {pw['radiator_skin_capacity_W'] / 1e6:.0f} MW, fins {pw['radiator_fins_m2']:,.0f} m2, "
              f"floor {', '.join(f'{k} {v:.0f}' for k, v in pw['floor_W_m2'].items())} W/m2; debris: {deb['outer_panes_replaced_per_year']:.0f} panes/yr, "
              f"{deb['holed_cells_per_year']:.1f} holed cells/yr")
    return res


def torus_block():
    """Design 6: its own sizing (sim/design6.py); here only dose, debris, battery and the
    spares, so all three designs are comparable."""
    glass = 0.0
    a, rc = D6["tube_radius_m"], D6["tube_centre_radius_m"]
    th0, th1 = [math.radians(x) for x in D6["zones_deg"]["glass"]] if "glass" in D6.get("zones_deg", {}) else (math.radians(30), math.pi)
    # glass zone of the tube surface: integral of 2 pi r a dtheta, r = rc + a cos(theta) (theta from the floor, outward)
    n = 400
    for i in range(n):
        t = th0 + (th1 - th0) * (i + 0.5) / n
        glass += 2 * math.pi * (rc + a * math.cos(t)) * a * (th1 - th0) / n
    deb = debris(glass, "sso700")
    p_el = D6["power"]["electric_MW"] * 1e6
    batt = p_el * ECLIPSE_MIN / 60 / 0.8 / 1e6
    out = {"glass_m2": glass, "debris": deb, "battery_MWh": batt, "battery_t": batt * 1e6 / BATT_WH_KG / 1000,
           "dose_mSv_per_year": {"value": dose("sso700", 5.0), "range": [dose("sso700", 5.0) / UNCERT["sso700"], dose("sso700", 5.0) * UNCERT["sso700"]]},
           "spares_first_year_t": deb["spares_t_per_year"]}
    print(f"drum6: glass {glass:,.0f} m2; debris {deb['outer_panes_replaced_per_year']:.0f} panes/yr, {deb['holed_cells_per_year']:.1f} holed cells/yr, "
          f"spares {deb['spares_t_per_year']:,.0f} t/yr; battery {batt:.1f} MWh, {out['battery_t']:.0f} t")
    return out


SOURCES = [
    "Globus, A. and Strout, J., Orbital Space Settlement Radiation Shielding, NSS Journal of Space Settlement (2017): https://nss.org/wp-content/uploads/NSS-JOURNAL-Orbital-Space-Settlement-Radiation-Shielding.pdf",
    "Globus et al., Equatorial Low Earth Orbit (ELEO): An Orbital Incubator and Nursery, USU SmallSat: https://digitalcommons.usu.edu/cgi/viewcontent.cgi?article=5938&context=smallsat",
    "NASA OCHMO, Radiation Protection technical brief (ISS dose rates): https://www.nasa.gov/wp-content/uploads/2023/03/radiation-protection-technical-brief-ochmo.pdf",
    "ISS effective dose 0.2-0.5 mSv/day, half trapped protons and half GCR (review): https://pmc.ncbi.nlm.nih.gov/articles/PMC10919966",
    "SiPM radiation study, SPENVIS AP8/AE8 for a 600 km SSO (proton dose dominates behind thin Al): https://arxiv.org/pdf/2003.08213",
    "NASA ORDEM 3.1 process document, NASA/TP-20220004345: https://ntrs.nasa.gov/api/citations/20220004345/downloads/TP-20220004345_ORDEM31_Process_Doc_final_20220314.pdf",
    "Flux comparison of MASTER-8 and ORDEM 3.1 (8th European Conference on Space Debris): https://conference.sdo.esoc.esa.int/proceedings/sdc8/paper/11/SDC8-paper11.pdf",
    "NASA Orbital Debris Quarterly News 26-2 (ORDEM 3.2 against 3.1): https://ntrs.nasa.gov/api/citations/20220008828/downloads/ODQN%2026-2_final%20version.pdf",
]


def check():
    """Hand checks of the formulas (printed)."""
    print("\nChecks against hand calculations")
    ok = True
    def close(lbl, got, want, tol=1e-6):
        nonlocal ok
        err = abs(got - want) / max(abs(want), 1e-30)
        print(f"  {'ok  ' if err <= tol else 'FAIL'} {lbl}: {got:.6g} vs {want:.6g}")
        ok = ok and err <= tol
    close("dose at the anchor wall = T0 + G0 (SSO)", dose("sso700", X0), 300.0)
    close("dose behind 5 m (SSO), GCR term alone", dose("sso700", 5.0), 150 * math.exp(-4.85 / 1.5), 1e-3)
    close("collar for 1 MW", 1e6 / (S_SUN * math.cos(math.radians(31.6)) * 0.30 * 0.90 * 0.85),
          1e6 / (1361 * 0.8517 * 0.30 * 0.90 * 0.85), 1e-3)
    close("one-sided radiator at 300 K", Q_SKIN, 0.9 * 5.670374e-8 * 8.1e9 - 150, 1e-9)
    # design 5's vault area by hand: half circle of radius a on the floor line, 2 pi a (pi R - 2 a)
    return ok


def main():
    print("Sizing with the shield always on (sim/cradle.py's shell model, both weight levers)\n")
    r4 = drum_block("drum", D4, CITY4, D4["sections_options"], lambda w: D4["vault"]["rise_m"], lambda n: False)
    r5 = drum_block("drum5", D5, CITY5, D5["sections_options"], lambda w: w / 2, lambda n: n == 2)
    r6 = torus_block()
    # dose table per orbit and thickness
    print("\nResident's dose, mSv per year (effective), behind x m of water equivalent")
    tab = {}
    for k, o in ORBITS.items():
        row = {f"{x:g}": dose(k, x) for x in THICK}
        tab[k] = {"label": o["label"], "mSv_per_year": row, "uncertainty_factor": UNCERT[k], "basis": o["basis"],
                  "for_earth_background_m": thickness_for(k, EARTH_MSV), "for_worker_limit_m": thickness_for(k, WORKER_MSV)}
        print(f"  {o['label']:70s} " + "  ".join(f"{x:g} m {v:7.1f}" for x, v in zip(THICK, row.values()))
              + f"   Earth-like ({EARTH_MSV} mSv/yr): {tab[k]['for_earth_background_m']:.1f} m; 20 mSv/yr: {tab[k]['for_worker_limit_m']:.1f} m")
    ok = check()
    OUT.update({"drum": r4, "drum5": r5, "drum6": r6, "dose": tab, "dose_model": {"X0_m": X0, "LT_m": LT, "LG_m": LG,
                "earth_background_mSv": EARTH_MSV, "worker_limit_mSv": WORKER_MSV},
                "debris_flux_per_m2_year": FLUX, "debris_basis": FLUX_BASIS, "sources": SOURCES, "checks_pass": ok})
    (ROOT / "sim/shield_power_results.json").write_text(json.dumps(OUT, indent=1, default=float), encoding="utf-8")
    # the blocks the page reads
    def rnd(v):
        if isinstance(v, dict):
            return {k: rnd(x) for k, x in v.items()}
        if isinstance(v, list):
            return [rnd(x) for x in v]
        if isinstance(v, float):
            return float(f"{v:.6g}")
        return v
    sized_note = ("Sized 2026-12-13 by sim/shield_power.py with the shell model of sim/cradle.py and both weight levers (glass, hull and city "
                  "counted toward the 5 m water equivalent; hoop carbon at 800 MPa). Per number of sections. Dose, debris, power and heat in "
                  "docs/shield-power-2026-12-13.md.")
    for F, D, r in ((D4F, D4, r4), (D5F, D5, r5)):
        D["sized"] = {"note": sized_note, "by_sections": rnd(r), "dose": rnd(tab["sso700"])}
        D["shield"]["note"] = ("Radiation shield, decided 2026-12-12: 5 m water equivalent, clear water between two glass skins over the vault "
                               "and in tanks under the floor, always on in mass, hull, launches and cost (see 'sized').")
        n0 = str(D.get("default_sections", D["sections_options"][0]))
        D["shield"]["solar_band_m"] = round(r[n0]["power"]["collar_width_m"], 1)
        D["shield"]["solar_band_basis"] = ("A flat ring of panels square to the axis at the end that faces the Sun, outside the floor's radius, sized "
                                           "for the town's electricity in June (Sun 32 deg off its normal): 30 % cells, 90 % packing, 15 % "
                                           "margin for ageing and storage; per number of sections in 'sized'. No mirrors.")
        F.write_text(json.dumps(D, indent=2, ensure_ascii=False), encoding="utf-8")
    D6["sized"] = {"note": "Dose, debris and battery added 2026-12-13 by sim/shield_power.py (the rest from sim/design6.py).",
                   "dose": rnd(tab["sso700"]), "debris": rnd(r6["debris"]), "glass_m2": round(r6["glass_m2"]),
                   "battery_MWh": round(r6["battery_MWh"], 1), "battery_t": round(r6["battery_t"], 1),
                   "spares_first_year_t": round(r6["spares_first_year_t"], 1), "dose_mSv_per_year": rnd(r6["dose_mSv_per_year"])}
    D6F.write_text(json.dumps(D6, indent=2, ensure_ascii=False), encoding="utf-8")
    print("\nwrote sim/shield_power_results.json and the 'sized' blocks in station/drum.json, drum5.json, drum6.json")
    if not ok:
        sys.exit(1)


if __name__ == "__main__":
    main()
