"""Design 6: a torus 500 m across with a 100 m living tube, sized as a shell of revolution.

    python sim/design6.py          # prints the tables, writes sim/design6_results.json

The author's design 6 (2026-12-12): ring about 500 m across, living tube about 100 m
across, a town in the bottom valley with terraces up the sides, a 5 m water-equivalent
radiation shield all round, a solar collar at the sunward end, all food grown on board,
0.75 g at the valley floor, the drums' dawn-dusk 700 km orbit, no mirrors, built with an
(assumed) 18 m Starship at 10 launches a day.

Dimensions as read here: the tube's centre line has radius 250 m (the ring is 500 m
across there, 600 m across its outside), the tube radius is 50 m, the valley floor is the
tube's outermost line at r = 300 m.

Model: sim/shell.py (membrane shell of revolution, meridional and hoop forces, self-stress
by compatibility) with the same materials, load cases and sizing rules as sim/cradle.py,
plus the pane, catch, ring and power checks below. Concept level, not a certification.
"""
import json
import math
from pathlib import Path

import numpy as np

import cradle as C
from shell import polygon_area, solve_membrane, tide_response

ROOT = Path(__file__).resolve().parent.parent
I = C.I
G0 = 9.80665
OUT = {}

# ---------------------------------------------------------------------------
# geometry and spin
# ---------------------------------------------------------------------------
R_C = 250.0                      # tube centre line
A = 50.0                         # tube radius
R_F = R_C + A                    # valley floor, the tube's outermost line
G_FLOOR = 0.75
OM = math.sqrt(G_FLOOR * G0 / R_F)
RPM = OM * 60 / (2 * math.pi)
P_AIR = C.P_AIR                  # 56.5 kPa, 34 % oxygen, as the drums
MAT, CF, CB, GL = C.MAT, C.CF, C.CB, C.GL

# Cross-section angle theta round the tube centre: 0 at the valley floor (outermost),
# positive toward the Sun's end (+z), +-180 at the crown (nearest the axis).
# Sunlight comes nearly along the axis (8 to 32 degrees off), from +z: it enters through
# glass on the sunward half and lands on the opaque anti-sunward half, where the
# terraces face it.
TH = {  # degrees
    "glass": (30.0, 180.0),       # sunward side from just above the valley to the crown
    "valley": (-30.0, 30.0),      # the valley town, about 52 m across
    "terraces": (-115.0, -30.0),  # terraces up the anti-sunward side, facing the Sun
    "farms": (-180.0, -115.0),    # upper wall to the crown: stacked farms and plant
}
TOWER_MAX_M = 36.0               # tallest buildings, at the valley's middle line
GLASS_CLEAR_M = 15.0             # least clearance under the glass

# ---------------------------------------------------------------------------
# shield: 5 m water equivalent everywhere
# ---------------------------------------------------------------------------
WATER_EQ = 5000.0                # kg/m2 of water equivalent
PE_FACTOR = 1.15                 # polyethylene shields about 15 % better than water per kg (GCR, hydrogen-rich)
PE_RHO = 950.0
PE_USD_KG = {"goal": 1.2, "cheap": 1.5, "realistic": 2.5}   # HDPE resin and block forming
WATER_USD_KG = 0.002
TANK_WEBS_KG_M2 = 13.0           # water needs cells and webs (sim/cradle.py: floor tank webs)
PE_BOND_KG_M2 = 4.0              # PE blocks need only light straps

# loads on the opaque side (kg per m2 of surface), from the city plan (plan/make_city6.py)
CITY6 = json.loads((ROOT / "station/city6.json").read_text(encoding="utf-8")) if (ROOT / "station/city6.json").exists() else None
LOAD = {"valley": 380.0, "terraces": 520.0, "farms": 650.0}
if CITY6:
    LOAD = {k: CITY6["loads_kg_m2"][k] for k in LOAD}
SOIL_IN_PATH = 150.0             # growing medium and paving under people: counted toward the shield
DECK = I["hull"]["deck_kg_m2"]
STIFF = I["hull"]["stiffener_factor"]
GLASS = C.GLASS                  # two 50 mm skins and frames, kg/m2
CELLS = C.CELLS                  # glass cell walls between the skins

# ---------------------------------------------------------------------------
# launch vehicle: the 18 m Starship (assumed) and today's V3
# ---------------------------------------------------------------------------
LAUNCH = json.loads((ROOT / "station/launch.json").read_text(encoding="utf-8"))
SHIP18 = LAUNCH["vehicles"]["starship_18m"] if "vehicles" in LAUNCH else None
PACK_18 = SHIP18["pack_sso_t"] if SHIP18 else 200.0
PACK_V3 = LAUNCH["orbits"]["sso"]["pack_t"]          # 40 t
PER_DAY = 10
SCRUB = 0.2


def label_of(theta_deg):
    for k, (a, b) in TH.items():
        if a <= theta_deg <= b:
            return k
    return "farms"


def shape(step=1.0):
    n = int(round(2 * math.pi * A / step))
    t = np.linspace(-math.pi, math.pi, n, endpoint=False)
    P = np.c_[R_C + A * np.cos(t), A * np.sin(t)]
    if C.polygon_area(P) < 0:
        P = P[::-1]
    nxt = np.roll(np.arange(len(P)), -1)
    mid = (P + P[nxt]) / 2
    th = np.degrees(np.arctan2(mid[:, 1], mid[:, 0] - R_C))
    lab = np.array([label_of(x) for x in th])
    return P, lab, th


def analyse(P, lab, shield="pe", sigma_hoop=None, cases=C.CASES):
    """As cradle.analyse, with per-edge loads by zone and the shield material per zone."""
    n = len(P)
    nxt = np.roll(np.arange(n), -1)
    L = np.linalg.norm(P[nxt] - P, axis=1)
    rm = (P[:, 0] + P[nxt, 0]) / 2
    zm = (P[:, 1] + P[nxt, 1]) / 2
    is_v = lab == "glass"
    is_f = ~is_v
    nv = is_v & np.roll(is_v, 1)
    ds = (L + np.roll(L, 1)) / 2
    s_t = sigma_hoop or CF["tension_allow_pa"]
    city = np.array([LOAD.get(z, 0.0) for z in lab])
    # shield mass on the opaque side: 5 m water equivalent less what lies in the way
    t_m = np.where(is_f, 0.05, 4e-4)
    t_h = np.where(nv, 4e-4, 0.05)
    for it in range(6):
        hull_kg = np.where(is_f, (t_m + (t_h + np.roll(t_h, -1)) / 2) * CF["rho"] * STIFF, 0.0)
        cab_kg = np.where(is_v, (t_m + (t_h + np.roll(t_h, -1)) / 2) * CB["rho"] * CB["fittings_factor"], 0.0)
        in_path_f = hull_kg + DECK + SOIL_IN_PATH * (lab != "farms")
        if shield == "pe":
            sh_f = np.maximum(0.0, WATER_EQ - in_path_f) / PE_FACTOR + PE_BOND_KG_M2
        else:
            sh_f = np.maximum(0.0, WATER_EQ - in_path_f) + TANK_WEBS_KG_M2
        sh_v = np.maximum(0.0, WATER_EQ - GLASS - CELLS - cab_kg)            # clear water between the skins
        E_e = np.where(is_f, CF["E_pa"], CB["E_pa"])
        E_n = np.where(nv, CB["E_pa"], CF["E_pa"])
        flex_e = L / (E_e * np.maximum(t_m, 1e-6) * rm)
        flex_n = P[:, 0] / (E_n * np.maximum(t_h, 1e-6) * ds)
        res = {}
        for name, cs in cases.items():
            vw = cs.get("vw", 1.0)
            vwf = np.where(zm > 0, 0.0, 1.0) if vw == "half" else np.full(n, float(vw))
            body = np.where(is_f, hull_kg + DECK + city + sh_f, 0.0)
            body = body + np.where(is_v, GLASS + CELLS + cab_kg + sh_v * vwf, 0.0)
            s = solve_membrane(P, P_AIR if cs["air"] else 0.0, body if cs["spin"] else np.zeros(n),
                               OM if cs["spin"] else 0.0, flex_edge=flex_e, flex_node=flex_n)
            res[name] = s
        new_m = np.zeros(n); new_h = np.zeros(n)
        comp = {"glass_meridional": 0.0, "glass_hoop": 0.0}
        for name, cs in cases.items():
            s = res[name]
            acc = cs["kind"] == "accident"
            Nm, Nh = s["N_phi"], s["N_theta"]
            fT, fC = s_t * (1.5 if acc else 1.0), CF["compression_allow_pa"] * (1.5 if acc else 1.0)
            cT = CB["ultimate_pa"] if acc else CB["working_pa"]
            req_m = np.where(is_f, np.where(Nm >= 0, Nm / fT, -Nm / fC), np.maximum(Nm, 0) / cT)
            req_h = np.where(nv, np.maximum(Nh, 0) / cT, np.where(Nh >= 0, Nh / fT, -Nh / fC))
            new_m = np.maximum(new_m, req_m); new_h = np.maximum(new_h, req_h)
            if cs["kind"] != "avoidable":
                comp["glass_meridional"] = max(comp["glass_meridional"], float(-Nm[is_v].min()))
                comp["glass_hoop"] = max(comp["glass_hoop"], float(-Nh[nv].min()))
        t_m = np.maximum(new_m, np.where(is_f, 0.004, 1e-5))
        t_h = np.maximum(new_h, np.where(nv, 1e-5, 0.004))
    ring = 2 * math.pi * rm
    area = lambda mask: float(np.sum(L * ring * mask))
    hull_kg = np.where(is_f, (t_m + (t_h + np.roll(t_h, -1)) / 2) * CF["rho"] * STIFF, 0.0)
    cab_kg = np.where(is_v, (t_m + (t_h + np.roll(t_h, -1)) / 2) * CB["rho"] * CB["fittings_factor"], 0.0)
    zones = {z: lab == z for z in ("valley", "terraces", "farms", "glass")}
    m = {
        "hull carbon (x1.5 stiffeners)": float(np.sum(hull_kg * L * ring)) / 1000,
        "deck": DECK * area(is_f) / 1000,
        "glass skins and frames": GLASS * area(is_v) / 1000,
        "glass cell walls": CELLS * area(is_v) / 1000,
        "glass-side cables": float(np.sum(cab_kg * L * ring)) / 1000,
    }
    shield_t = {"water over the glass": float(np.sum(sh_v * is_v * L * ring)) / 1000,
                ("polyethylene under the town" if shield == "pe" else "water under the town"): float(np.sum(sh_f * is_f * L * ring)) / 1000}
    city_t = {z: LOAD[z] * area(zones[z]) / 1000 for z in ("valley", "terraces", "farms")}
    A_cross = polygon_area(P)
    air = C.AIR_RHO * A_cross * 2 * math.pi * R_C / 1000
    return {"res": res, "masses_t": m, "shield_t": shield_t, "city_t": city_t, "air_t": air,
            "structure_t": sum(m.values()), "shield_total_t": sum(shield_t.values()), "city_total_t": sum(city_t.values()),
            "areas_m2": {z: area(v) for z, v in zones.items()}, "A_cross_m2": A_cross, "comp": comp,
            "t_m": t_m, "t_h": t_h, "P": P, "lab": lab, "nv": nv, "ds": ds, "L": L, "rm": rm, "sh_f": sh_f, "sh_v": sh_v,
            "forces": {k: {"glass_merid_MN": [float(v["N_phi"][is_v].min() / 1e6), float(v["N_phi"][is_v].max() / 1e6)],
                           "opaque_merid_MN": [float(v["N_phi"][is_f].min() / 1e6), float(v["N_phi"][is_f].max() / 1e6)],
                           "glass_hoop_MN": [float(v["N_theta"][nv].min() / 1e6), float(v["N_theta"][nv].max() / 1e6)],
                           "opaque_hoop_MN": [float(v["N_theta"][~nv].min() / 1e6), float(v["N_theta"][~nv].max() / 1e6)],
                           "residual": float(v["residual"])} for k, v in res.items()}}


def panes(a):
    """Water cells on the glass side: the outer pane holds pad + rho g h against vacuum,
    the inner pane the difference to the air; both within the long-pane allowable."""
    q_ok = GL["tension_allow_pa"] * I["vault"]["glass_m"]**2 / (0.75 * I["vault"]["pane_short_m"]**2)
    pad = I["shield"]["pad_pressure_pa"]
    # the glass side's highest spin gravity is at its lowest point (theta = 30 deg)
    r_low = R_C + A * math.cos(math.radians(TH["glass"][0]))
    g = OM**2 * r_low
    h_out = (q_ok - pad) / (1000 * g)                        # outer pane: pad + rho g h <= q_ok
    h_in = (q_ok + P_AIR - pad) / (1000 * g)                 # inner pane: water against air
    h = min(h_out, h_in)
    # cell height measured along gravity (radially); along the arch a cell spans h / |sin theta|
    return {"pane_allow_kpa": q_ok / 1e3, "g_at_lowest_glass_mps2": g, "cell_height_max_m": h,
            "cells_round_the_tube": math.ceil(2 * A / h * 1.2)}


def catch_berths(total_t):
    r_c = R_F + 5.5 + 6.0                                   # under the shield, 6 m outside it
    v = OM * r_c
    g = OM**2 * r_c
    f = 260e3 * g
    ve = 380 * G0
    prop_in = 260e3 * (1 - math.exp(-v / ve)) / 1000
    prop_out = 150e3 * (math.exp(v / ve) - 1) / 1000
    shift = 260e3 * r_c / (total_t * 1e3)
    return {"cradle_radius_m": r_c, "catch_speed_m_s": v, "gravity_g": g / G0, "hold_force_MN": f / 1e6,
            "propellant_in_t": prop_in, "propellant_out_t": prop_out, "centre_shift_m": shift}


def ring_tide(a, total_t):
    P, ds, t_h, nv = a["P"], a["ds"], a["t_h"], a["nv"]
    E = np.where(nv, CB["E_pa"], CF["E_pa"])
    k = E * t_h * ds
    rbar = float(np.sum(k * P[:, 0]) / np.sum(k))
    EI = float(np.sum(k * (P[:, 0] - rbar)**2))
    m = total_t * 1000 / (2 * math.pi * R_C)
    T_p = P_AIR * a["A_cross_m2"]
    n_orb = math.sqrt(3.986004418e14 / (6378137 + 700e3)**3)
    eps = (3 * T_p / R_C**2 + 9 * EI / R_C**4) / (m * OM**2)
    pro = tide_response(m, OM, T_p, EI, R_C, n_orb, +1)
    ret = tide_response(m, OM, T_p, EI, R_C, n_orb, -1)
    return {"eps": eps, "eps_resonance_retrograde": 6 * n_orb / OM, "prograde_amp_m": pro["amp_m"], "retrograde_amp_m": ret["amp_m"],
            "prograde_detune": pro["detune"], "retrograde_detune": ret["detune"]}


def light_and_power(a, people):
    """Sunlight into the tube, power and heat. The Sun is 8 to 32 degrees off the axis
    (dawn-dusk orbit, station/launch.json); the glass on the sunward half sees it nearly
    face on. Transmission through 5 m of water (energy, whole solar spectrum: about
    40 %; visible about 75 %) and Fresnel losses at four surfaces (about 0.88)."""
    S = 1361.0
    ap = 4 * math.pi * R_C * A                   # the tube projected on the end plane
    t_energy, t_vis, fres = 0.40, 0.75, 0.88
    into = {}
    for nm, off in (("equinox", 8.2), ("December", 15.3), ("June", 31.6)):
        into[nm] = S * math.cos(math.radians(off)) * ap * t_energy * fres
    receive = a["areas_m2"]["valley"] + a["areas_m2"]["terraces"]
    lit_wm2 = {k: v / receive for k, v in into.items()}
    # power: homes and life support, farms (lamps for what sunlight does not grow), grown meat
    kw = {"homes, life support, water, air (per person)": 4.0,
          "stacked farms under lamps (per person, 45 m2 of crops)": 8.5,
          "grown meat bioreactors and feed crops (per person)": 2.5,
          "industry and workshops (per person)": 1.0}
    p_el = sum(kw.values()) * people * 1e3
    cell_wm2 = S * 0.93 * 0.30 * 0.90            # 30 % cells, 90 % packing, cos about 0.93
    collar_area = p_el / (cell_wm2 * 0.85)       # 15 % margin for ageing and storage losses
    w_collar = math.sqrt(R_F**2 + collar_area / math.pi) - R_F
    collar_t = collar_area * I["solar"]["kg_m2"] / 1000
    # heat: everything that comes in leaves as infrared. The vault water absorbs most of the
    # sunlight's infrared (about 60 % of the energy); its outer glass radiates that straight
    # to space at about 300 K, and pumped loops carry the rest to the radiators.
    sb = 5.670374e-8
    water_abs = S * math.cos(math.radians(8.2)) * ap * fres * (1 - t_energy)
    glass_self = a["areas_m2"]["glass"] * (0.9 * sb * 300**4)
    water_residual = max(0.0, water_abs - glass_self)
    heat = max(into.values()) + p_el + water_residual
    # the anti-sunward outer skin (the opaque half) faces away from the Sun: a radiator via
    # pumped loops in the shield; 300 K, emissivity 0.9, Earth's infrared and albedo on it
    q_rad = 0.9 * sb * 300**4 - 150.0
    skin = (a["areas_m2"]["terraces"] + a["areas_m2"]["farms"]) * 1.05
    fins = max(0.0, heat - skin * q_rad) / (2 * 0.9 * sb * 300**4 - 250.0)
    return {"aperture_m2": ap, "sunlight_into_tube_W": into, "town_receives_W_m2": lit_wm2,
            "visible_transmission": t_vis, "power_kW_per_person": kw, "electric_W": p_el,
            "collar_area_m2": collar_area, "collar_width_m": w_collar, "collar_t": collar_t,
            "heat_W": heat, "vault_water_absorbs_W": water_abs, "vault_glass_radiates_W": glass_self, "vault_water_residual_W": water_residual, "radiator_skin_m2": skin, "radiator_skin_W_m2": q_rad, "radiator_fins_m2": fins,
            "radiator_fins_t": fins * 8.0 / 1000}


def failures(a, total_t):
    """Failure cases for one open tube: no bulkheads or doors divide it (the author,
    2026-12-12), so a leak drains the whole air volume. Choked flow through a hole of area
    a: mdot = 0.0404 p a / sqrt(T) (air, SI)."""
    V = a["A_cross_m2"] * 2 * math.pi * R_C
    M_air = a["air_t"] * 1000
    T = 293.0
    rate = lambda area: 0.0404 * P_AIR * area / math.sqrt(T)
    # people need about 12 kPa of oxygen for normal function (hypoxia below), here 34 % of the
    # pressure: the total may fall to about 35 kPa before it matters
    p_lim = 35e3
    out = {"air_volume_m3": V, "air_t": M_air / 1000}
    for nm, area in (("a 1 cm debris hole", math.pi * 0.005**2), ("a 10 cm hole", math.pi * 0.05**2),
                     ("one inner and outer pane lost together (2.5 x 16 m)", 2.5 * 16), ("a 1 m2 tear in the hull", 1.0)):
        tau = M_air / rate(area)
        out[nm] = {"area_m2": area, "leak_kg_s": rate(area), "minutes_to_35_kPa": tau * math.log(P_AIR / p_lim) / 60,
                   "minutes_to_lose_1_percent": tau * 0.01005 / 60}
    # debris: the water between the skins is a Whipple shield. A 1 cm aluminium sphere at
    # 10 km/s breaks up on the outer pane; the spray stops within about 1 m of water.
    out["debris_1cm"] = ("Glass side: the outer 50 mm pane is holed and the debris breaks up; the cloud stops in the first metre of water "
                         "(a Whipple shield 5 m deep). The cell's water boils into the hole and freezes over it; the inner pane and the air "
                         "are not touched. The cell is refilled after a robot replaces the outer pane. Opaque side: about 4.3 m of polyethylene "
                         "and the hull, nothing reaches the air.")
    out["fire"] = ("One 12 million m3 space with 34 % oxygen at 56.5 kPa (the drums' exploration atmosphere): materials burn more "
                   "readily than in Earth's air, and with no compartments smoke spreads round the whole ring. Countermeasures: materials "
                   "rated for 34 % oxygen, water-mist suppression in every building and farm deck, smoke extraction along the crown, "
                   "and buildings that are their own refuges (sealed rooms with air for a day). The cost is mostly in materials and "
                   "the mist system, not mass; there is no way to close off a burning district.")
    out["leak_basis"] = ("With no bulkheads a leak empties the whole tube, but the air volume is so large that even losing a whole pane "
                         "pair (40 m2) gives time to act. Detection: pressure and acoustic sensors on every cable node; patching: "
                         "robot crawlers with patch plates on both skins; refuges: every building can be sealed and holds air for a day "
                         "for its residents; a pressurised tunnel or shuttle to the berths for evacuation.")
    return out


def verify():
    """The shell model on two known answers (cradle.verify does more): a torus of these
    dimensions under pressure, and a spinning hoop of mass."""
    out = {}
    n = 600
    t = np.linspace(0, 2 * np.pi, n, endpoint=False)
    Pt = np.c_[R_C + A * np.cos(t), A * np.sin(t)]
    L = np.linalg.norm(np.roll(Pt, -1, 0) - Pt, axis=1); rm = (Pt[:, 0] + np.roll(Pt, -1, 0)[:, 0]) / 2
    ds = (L + np.roll(L, 1)) / 2
    s = solve_membrane(Pt, P_AIR, np.zeros(n), 0.0, flex_edge=L / rm, flex_node=Pt[:, 0] / ds)
    ex = P_AIR * A * (s["rm"] + R_C) / (2 * s["rm"])
    out["torus r 250 / 50 m under 56.5 kPa: meridional N (worst edge)"] = (float(s["N_phi"][np.argmax(np.abs(s["N_phi"] - ex))]),
                                                                           float(ex[np.argmax(np.abs(s["N_phi"] - ex))]),
                                                                           float(np.abs(s["N_phi"] - ex).max() / ex.max()))
    out["torus r 250 / 50 m under 56.5 kPa: hoop N (worst node)"] = (float(s["N_theta"][np.argmax(np.abs(s["N_theta"] - P_AIR * A / 2))]),
                                                                       P_AIR * A / 2, float(np.abs(s["N_theta"] - P_AIR * A / 2).max() / (P_AIR * A / 2)))
    body = np.full(n, 1000.0)
    s2 = solve_membrane(Pt, 0.0, body, OM, flex_edge=L / rm, flex_node=Pt[:, 0] / ds)
    tot = float(s2["H"].sum()); exact = float(np.sum(body * L * rm * OM**2 * rm))
    out["spinning torus of mass: sum of hoop forces against the load"] = (tot, exact, abs(tot - exact) / exact)
    print("\nVerification against known answers")
    for k, (mv, ev, err) in out.items():
        print(f"  {k:62s} model {mv:14.6g}  exact {ev:14.6g}  error {err * 100:7.4f} %")
    return {k: {"model": v[0], "exact": v[1], "error": v[2]} for k, v in out.items()}


def costs(total, parts, launches18, launchesV3):
    """Per scenario: launches plus hardware. Structure and glass at the drums' structure
    $/kg, the city at the city $/kg, shield and soil as bulk; 18 m launch prices assumed."""
    D5 = C.D
    sc = {}
    for s in ("goal", "cheap", "realistic"):
        lp18 = SHIP18["launch_usd"][s] if SHIP18 else {"goal": 25e6, "cheap": 50e6, "realistic": 250e6}[s]
        lpv3 = json.loads((ROOT / "station/costs.json").read_text(encoding="utf-8"))["scenarios"][s]["launch_usd"]
        hw = (parts["structure_t"] * 1e3 * D5["structure_usd_per_kg"][s]
              + parts["city_t"] * 1e3 * D5["city_usd_per_kg"][s]
              + parts["pe_t"] * 1e3 * PE_USD_KG[s]
              + parts["water_t"] * 1e3 * WATER_USD_KG
              + parts["collar_t"] * 1e3 * D5["structure_usd_per_kg"][s]
              + parts["radiator_t"] * 1e3 * D5["structure_usd_per_kg"][s]
              + 20 * json.loads((ROOT / "station/costs.json").read_text(encoding="utf-8"))["scenarios"][s]["tug_usd"])
        sc[s] = {"launch_usd_18m": lp18, "hardware_usd": hw, "total_usd_18m": hw + launches18 * lp18,
                 "launch_usd_v3": lpv3, "total_usd_v3": hw + launchesV3 * lpv3}
    return sc


def main():
    OUT["verification"] = verify()
    P, lab, th = shape()
    pe = analyse(P, lab, "pe")
    wa = analyse(P, lab, "water")
    # which underneath: polyethylene or water, by mass and by cost once launches are counted
    under = {}
    for nm, a in (("polyethylene", pe), ("water", wa)):
        mass = a["structure_t"] + a["shield_total_t"] + a["city_total_t"] + a["air_t"]
        under[nm] = {"total_t": mass, "shield_under_t": list(a["shield_t"].values())[1]}
    print(f"\nDesign 6: torus, centre line r {R_C:.0f} m, tube radius {A:.0f} m, valley floor r {R_F:.0f} m; "
          f"{RPM:.2f} rpm for {G_FLOOR} g at the floor (crown {G_FLOOR * (R_C - A) / R_F:.2f} g); rim speed {OM * R_F:.1f} m/s")
    print("  zones (surface m2): " + ", ".join(f"{k} {v:,.0f}" for k, v in pe["areas_m2"].items()))
    print(f"  under the town: polyethylene {under['polyethylene']['shield_under_t'] / 1e3:,.0f} kt against water {under['water']['shield_under_t'] / 1e3:,.0f} kt; "
          f"totals {under['polyethylene']['total_t'] / 1e6:.3f} against {under['water']['total_t'] / 1e6:.3f} Mt")
    a = pe
    print("\nLoad cases (MN/m; glass side [min,max], opaque side [min,max])")
    for k, v in a["forces"].items():
        print(f"  {k:42s} merid glass {v['glass_merid_MN'][0]:6.2f}..{v['glass_merid_MN'][1]:5.2f} opaque {v['opaque_merid_MN'][0]:6.2f}..{v['opaque_merid_MN'][1]:5.2f}  "
              f"hoop glass {v['glass_hoop_MN'][0]:6.2f}..{v['glass_hoop_MN'][1]:5.2f} opaque {v['opaque_hoop_MN'][0]:6.2f}..{v['opaque_hoop_MN'][1]:5.2f}  (res {v['residual']:.0e})")
    print(f"  compression on the glass side (not avoidable cases): meridional {a['comp']['glass_meridional'] / 1e6:.2f}, hoop {a['comp']['glass_hoop'] / 1e6:.2f} MN/m"
          f" (panes take 3.2 MN/m in plane)")
    pn = panes(a)
    print(f"\nPanes: allowable {pn['pane_allow_kpa']:.1f} kPa, water cells at most {pn['cell_height_max_m']:.1f} m tall along gravity, about {pn['cells_round_the_tube']} cells round the glass side")
    people = CITY6["population"]["total"] if CITY6 else 1200
    lp = light_and_power(a, people)
    extra = {"solar collar": lp["collar_t"], "radiator fins": lp["radiator_fins_t"],
             "catch berths (4 cradles, ballast)": 4 * (80 + 330),
             "pumped heat loops in the shield": 0.6 * (a["areas_m2"]["terraces"] + a["areas_m2"]["farms"]) / 1000 * 4.0}
    structure = a["structure_t"] + sum(extra.values())
    water = a["shield_t"]["water over the glass"]
    pe_t = a["shield_t"]["polyethylene under the town"]
    city = a["city_total_t"]
    total = structure + water + pe_t + city + a["air_t"]
    cb = catch_berths(total)
    tide = ring_tide(a, total)
    fl = failures(a, total)
    print("\nFailures (one open tube, no bulkheads):")
    for k_, v in fl.items():
        if isinstance(v, dict):
            print(f"  {k_:52s} leak {v['leak_kg_s']:9.2f} kg/s; 1 % of the air in {v['minutes_to_lose_1_percent']:10.1f} min; down to 35 kPa in {v['minutes_to_35_kPa']:10.1f} min")
    launches18 = math.ceil(total / PACK_18)
    launchesV3 = math.ceil(total / PACK_V3)
    per_day = PER_DAY * (1 - SCRUB)
    days18 = launches18 / per_day
    daysV3 = launchesV3 / per_day
    cost = costs(total, {"structure_t": structure - extra["solar collar"] - extra["radiator fins"], "city_t": city, "pe_t": pe_t, "water_t": water,
                         "collar_t": lp["collar_t"], "radiator_t": lp["radiator_fins_t"]}, launches18, launchesV3)
    masses = {**a["masses_t"], **extra, "water over the glass": water, "polyethylene under the town": pe_t,
              **{f"town and farms: {k}": v for k, v in a["city_t"].items()}, "air": a["air_t"]}
    print("\nMass (t)")
    for k, v in masses.items():
        print(f"  {k:44s} {v:14,.0f}")
    print(f"  {'total':44s} {total:14,.0f}   (structure {structure:,.0f}, shield {water + pe_t:,.0f}, town {city:,.0f})")
    print(f"\nLaunches: 18 m Starship at {PACK_18:.0f} t (assumed): {launches18:,}; V3 at {PACK_V3:.0f} t: {launchesV3:,}")
    print(f"Build at {PER_DAY} a day, {SCRUB:.0%} weather scrubs: 18 m {days18:,.0f} days ({days18 / 365.25:.1f} years); V3 {daysV3:,.0f} days ({daysV3 / 365.25:.1f} years)")
    for s, v in cost.items():
        print(f"  {s:10s} hardware ${v['hardware_usd'] / 1e12:.2f} T; with 18 m ships at ${v['launch_usd_18m'] / 1e6:.0f} M ${v['total_usd_18m'] / 1e12:.2f} T; "
              f"with V3 at ${v['launch_usd_v3'] / 1e6:.0f} M ${v['total_usd_v3'] / 1e12:.2f} T")
    print(f"\nCatch berths: cradle at r {cb['cradle_radius_m']:.0f} m, catch at {cb['catch_speed_m_s']:.1f} m/s, holding {cb['hold_force_MN']:.2f} MN for 260 t "
          f"({cb['gravity_g']:.2f} g); propellant {cb['propellant_in_t']:.1f} t in, {cb['propellant_out_t']:.1f} t out; centre of mass moves {cb['centre_shift_m']:.3f} m before ballast")
    print(f"Ring against the tide: stiffness ratio eps {tide['eps']:.2f} (resonance would need {tide['eps_resonance_retrograde']:.3f} and a retrograde spin); "
          f"ovalisation {tide['prograde_amp_m'] * 100:.1f} cm")
    print(f"\nLight: sunlight into the tube {lp['sunlight_into_tube_W']['June'] / 1e6:.0f} MW (June) to {lp['sunlight_into_tube_W']['equinox'] / 1e6:.0f} MW (equinox); "
          f"averaged over the town's surface (valley and terraces) {lp['town_receives_W_m2']['June']:.0f} to {lp['town_receives_W_m2']['equinox']:.0f} W/m2 round the clock")
    print(f"Power {lp['electric_W'] / 1e6:.1f} MW for {people:,} people: collar {lp['collar_area_m2']:,.0f} m2, {lp['collar_width_m']:.1f} m wide, {lp['collar_t']:,.0f} t")
    print(f"Vault water absorbs {lp['vault_water_absorbs_W'] / 1e6:.0f} MW of sunlight; its outer glass radiates {lp['vault_glass_radiates_W'] / 1e6:.0f} MW at 300 K; "
          f"{lp['vault_water_residual_W'] / 1e6:.0f} MW go to the radiators by pumped loops")
    print(f"Heat {lp['heat_W'] / 1e6:.0f} MW: the shaded outer skin {lp['radiator_skin_m2']:,.0f} m2 at {lp['radiator_skin_W_m2']:.0f} W/m2, plus fins {lp['radiator_fins_m2']:,.0f} m2")
    OUT.update({"geometry": {"tube_centre_radius_m": R_C, "tube_radius_m": A, "floor_radius_m": R_F, "outer_diameter_m": 2 * R_F,
                             "spin_rpm": RPM, "omega_rad_s": OM, "g_floor": G_FLOOR, "g_crown": G_FLOOR * (R_C - A) / R_F,
                             "rim_speed_m_s": OM * R_F, "zones_deg": TH, "tower_max_m": TOWER_MAX_M, "glass_clearance_m": GLASS_CLEAR_M},
                "areas_m2": a["areas_m2"], "under_town_choice": under, "forces": a["forces"], "glass_compression_N_per_m": a["comp"],
                "panes": pn, "masses_t": masses, "structure_t": structure, "water_t": water, "pe_t": pe_t, "city_t": city, "air_t": a["air_t"],
                "total_t": total, "launches_18m": launches18, "launches_v3": launchesV3, "pack_18m_t": PACK_18, "pack_v3_t": PACK_V3,
                "build_days_18m": days18, "build_days_v3": daysV3, "per_day": PER_DAY, "scrub": SCRUB,
                "costs": cost, "catch": cb, "failures": fl, "tide": tide, "light_power": lp, "people": people,
                "shield_kg_m2": {"glass_water": float(np.median(a["sh_v"][a["lab"] == "glass"])),
                                 "pe_valley": float(np.median(a["sh_f"][a["lab"] == "valley"])),
                                 "pe_farms": float(np.median(a["sh_f"][a["lab"] == "farms"]))},
                "hull_carbon_mm": {z: float(np.median((a["t_m"] + a["t_h"])[a["lab"] == z]) * 1000 / 2) for z in ("valley", "terraces", "farms")},
                "glass_cables_cm2_per_m": {"meridional": float(a["t_m"][a["lab"] == "glass"].max() * 1e4),
                                           "hoop": float(a["t_h"][a["nv"]].max() * 1e4)}})
    (ROOT / "sim/design6_results.json").write_text(json.dumps(OUT, indent=1, default=float), encoding="utf-8")
    print("\nwrote sim/design6_results.json")


if __name__ == "__main__":
    main()
