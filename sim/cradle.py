"""Cradle (round tube) against flat floor for design 5, as shells of revolution.

    python sim/cradle.py            # prints the tables, writes sim/cradle_results.json

The author asked (2026-12-12): make the floor a cradle, curved across its width, so floor
and vault together form one round tube (like the Stanford torus), simulate it, and
switch if it looks ok. This script answers that and optimises the weight.

Model (sim/shell.py): the drum's cross-section turned once round the axis, as a
membrane shell of revolution: meridional and hoop forces from equilibrium, self-stress
fixed by compatibility. It keeps the hoop direction, which the per-radian 2D arch of
sim/structure.py left out; that changes the vault's verdict (see the doc).

Same inputs as structure.py (station/drum5.json, sim/inputs.json), same load cases.
"""
import json
import math
from pathlib import Path

import numpy as np

from shell import polygon_area, solve_membrane, ring_freqs, tide_response, discrete_ring_modes

ROOT = Path(__file__).resolve().parent.parent
D = json.loads((ROOT / "station/drum5.json").read_text(encoding="utf-8"))
I = json.loads((ROOT / "sim/inputs.json").read_text(encoding="utf-8"))
G0 = 9.80665
R = D["radius_m"]                                   # floor's lowest line, 0.75 g
OM = D["spin_rpm"] * 2 * math.pi / 60
P_AIR = D["atmosphere_kpa"] * 1000
CITY = D["city_load_kg_m2"]
W_FLOOR = I["sections"] * D["section_length_m"]     # 200 m of town across
SH, MAT = I["shield"], I["materials"]
CF, CB, GL = MAT["cfrp_hull"], MAT["cfrp_cable"], MAT["glass"]
VA = I["vault"]
WATER = SH["vault_water_m"] * SH["water_kg_m3"]      # 5 m of water, kg/m2
GLASS = 2 * VA["glass_m"] * GL["rho"] + 2 * VA["frames_kg_m2"]   # two skins and frames
CELLS = 0.89 * MAT["web_glass_m"] * GL["rho"]        # glass cell walls (structure.py: 0.89 m2 per m2)
DECK = I["hull"]["deck_kg_m2"]
WEBS_FLOOR = 13.0                                    # floor tank webs, kg/m2 (structure.py, average)
STIFF = I["hull"]["stiffener_factor"]
SLOPE_OK = 1 / 28                                    # step-free rule of the city plan
AIR_RHO = P_AIR / (287.0 * 293.0) * (0.34 * 32 + 0.66 * 28) / 28.97   # 34 % oxygen
OUT = {}


# ---------------------------------------------------------------------------
# shapes: closed polygons (r, z), counter-clockwise, edge labels floor / fillet / vault
# ---------------------------------------------------------------------------
def arc(c, rad, a0, a1, step):
    n = max(2, int(math.ceil(abs(a1 - a0) * rad / step)))
    t = np.linspace(a0, a1, n + 1)[:-1]
    return np.c_[c[0] + rad * np.cos(t), c[1] + rad * np.sin(t)]


def shape_d(h=100.0, fillet=0.0, width=W_FLOOR, step=2.0):
    """Flat floor `width` wide at r = R, glass vault a circular arc rising h at the
    middle (h = width/2: today's half circle), optional fillet where they meet."""
    hw = width / 2
    rho = (h**2 + hw**2) / (2 * h)
    cv = np.array([R - h + rho, 0.0])
    pts, lab = [], []
    if fillet > 0:
        # the floor stays flat and `width` wide; a fillet of radius f turns up from each edge,
        # and the vault is a circle centred on the floor line, tangent to both fillets
        f = fillet
        cfp = np.array([R - f, hw])
        rho = f + math.sqrt(f**2 + hw**2)
        cv = np.array([R, 0.0])
        u = (cfp - cv) / np.linalg.norm(cfp - cv)
        tv = cv + rho * u                               # tangent point on the vault
        z_t = hw
        floor = np.c_[np.full(int(2 * z_t / step) + 1, R), np.linspace(-z_t, z_t, int(2 * z_t / step) + 1)][:-1]
        pts.append(floor); lab += ["floor"] * len(floor)
        fa = arc(cfp, f, 0.0, math.atan2(u[1], u[0]), step / 2)
        pts.append(fa); lab += ["fillet"] * len(fa)
        psi0 = math.atan2(tv[1] - cv[1], tv[0] - cv[0])
        va = arc(cv, rho, psi0, 2 * math.pi - psi0, step)
        pts.append(va); lab += ["vault"] * len(va)
        cfm = np.array([R - f, -hw])
        um = (cfm - cv) / np.linalg.norm(cfm - cv)
        fb = arc(cfm, f, math.atan2(um[1], um[0]), 0.0, step / 2)
        pts.append(fb); lab += ["fillet"] * len(fb)
    else:
        floor = np.c_[np.full(int(width / step) + 1, R), np.linspace(-hw, hw, int(width / step) + 1)][:-1]
        pts.append(floor); lab += ["floor"] * len(floor)
        psi0 = math.atan2(hw, h - rho)
        va = arc(cv, rho, psi0, 2 * math.pi - psi0, step)
        pts.append(va); lab += ["vault"] * len(va)
    P = np.vstack(pts)
    assert polygon_area(P) > 0
    return P, np.array(lab)


def shape_tube(a, floor_arc=W_FLOOR, step=2.0):
    """Round tube of radius a whose lowest line is at r = R; the floor is the bottom
    `floor_arc` metres of it (the cradle), the rest is glass vault."""
    beta = floor_arc / (2 * a)
    if beta >= math.pi:
        raise ValueError("floor longer than the tube")
    c = np.array([R - a, 0.0])
    P = arc(c, a, -math.pi, math.pi, step)
    ang = np.arctan2(P[:, 1] - c[1], P[:, 0] - c[0])
    # edge s runs from node s to s+1: label by its middle
    mid = np.arctan2((P[:, 1] + np.roll(P[:, 1], -1)) / 2 - c[1], (P[:, 0] + np.roll(P[:, 0], -1)) / 2 - c[0])
    lab = np.where(np.abs(mid) <= beta, "floor", "vault")
    return P, lab


# ---------------------------------------------------------------------------
# load cases (as structure.py)
# ---------------------------------------------------------------------------
CASES = {
    "operating (air, spin, water)": dict(air=True, spin=True, vw=1.0, kind="operating"),
    "construction: air, no spin": dict(air=True, spin=False, vw=0.0, kind="avoidable"),
    "spun up, no air, no water (build order)": dict(air=False, spin=True, vw=0.0, fw=0.0, kind="operating"),
    "spinning, vault water not yet in": dict(air=True, spin=True, vw=0.0, kind="operating"),
    "air lost while spinning": dict(air=False, spin=True, vw=1.0, kind="accident"),
    "half the vault water drained": dict(air=True, spin=True, vw="half", kind="accident"),
}


def analyse(P, lab, water_floor_m=5.0, water_vault_m=5.0, sigma_hoop=None, verbose=False, cases=CASES, beam_corner=False):
    """Size floor carbon and vault cables for every case (fully stressed, iterated), and
    return forces, sizes, masses and checks."""
    n = len(P)
    nxt = np.roll(np.arange(n), -1)
    L = np.linalg.norm(P[nxt] - P, axis=1)
    rm = (P[:, 0] + P[nxt, 0]) / 2
    zm = (P[:, 1] + P[nxt, 1]) / 2
    is_v = lab == "vault"
    is_f = ~is_v
    is_city = lab == "floor"
    # node labels: a node is vault only if both its edges are
    nv = is_v & np.roll(is_v, 1)
    ds = (L + np.roll(L, 1)) / 2
    s_t = sigma_hoop or CF["tension_allow_pa"]
    # starting sizes (m of material per m)
    t_m = np.where(is_f, 0.05, 4e-4)                  # meridional, per edge
    t_h = np.where(nv, 4e-4, 0.05)                    # hoop, per node
    comp = {}
    for it in range(6):
        hull_kg = np.where(is_f, (t_m + (t_h + np.roll(t_h, -1)) / 2) * CF["rho"] * STIFF, 0.0)
        cab_kg = np.where(is_v, (t_m + (t_h + np.roll(t_h, -1)) / 2) * CB["rho"] * CB["fittings_factor"], 0.0)
        E_e = np.where(is_f, CF["E_pa"], CB["E_pa"])
        E_n = np.where(nv, CB["E_pa"], CF["E_pa"])
        flex_e = L / (E_e * np.maximum(t_m, 1e-6) * rm)
        flex_n = P[:, 0] / (E_n * np.maximum(t_h, 1e-6) * ds)
        res = {}
        for name, cs in cases.items():
            vw = cs.get("vw", 1.0)
            vwf = np.where(zm > 0, 0.0, 1.0) if vw == "half" else np.full(n, float(vw))
            fw = cs.get("fw", 1.0)
            body = np.where(is_f, hull_kg + DECK * is_city + WEBS_FLOOR * is_f + CITY * is_city + water_floor_m * 1000 * fw, 0.0)
            body = body + np.where(is_v, GLASS + CELLS + cab_kg + water_vault_m * 1000 * vwf, 0.0)
            s = solve_membrane(P, P_AIR if cs["air"] else 0.0, body if cs["spin"] else np.zeros(n),
                               OM if cs["spin"] else 0.0, flex_edge=flex_e, flex_node=flex_n)
            res[name] = s
        # resize
        new_m = np.zeros(n); new_h = np.zeros(n)
        comp = {"vault_meridional": 0.0, "vault_hoop": 0.0, "floor_hoop_MPa": 0.0, "floor_merid_MPa": 0.0}
        for name, cs in cases.items():
            s = res[name]
            acc = cs["kind"] == "accident"
            Nm, Nh = s["N_phi"], s["N_theta"]
            # floor carbon: tension or compression allowable (x1.5 for accidents)
            fT, fC = s_t * (1.5 if acc else 1.0), CF["compression_allow_pa"] * (1.5 if acc else 1.0)
            cT = CB["ultimate_pa"] if acc else CB["working_pa"]
            req_m = np.where(is_f, np.where(Nm >= 0, Nm / fT, -Nm / fC), np.maximum(Nm, 0) / cT)
            req_h = np.where(nv, np.maximum(Nh, 0) / cT, np.where(Nh >= 0, Nh / fT, -Nh / fC))
            new_m = np.maximum(new_m, req_m); new_h = np.maximum(new_h, req_h)
            if cs["kind"] != "avoidable":
                comp["vault_meridional"] = max(comp["vault_meridional"], float(-Nm[is_v].min()) if is_v.any() else 0.0)
                comp["vault_hoop"] = max(comp["vault_hoop"], float(-Nh[nv].min()) if nv.any() else 0.0)
        t_m = np.maximum(new_m, np.where(is_f, 0.004, 1e-5))
        t_h = np.maximum(new_h, np.where(nv, 1e-5, 0.004))
    # masses for the two-section drum (t); 2 pi r per edge
    ring = 2 * math.pi * rm
    corner = (lab != np.roll(lab, 1))                  # nodes where floor meets vault
    ring_beam_t = 0.0
    if beam_corner:
        # A membrane puts the vault feet's inward pull into a ring at the kink. The floor
        # really spreads it by bending over its decay length (structure.py's beam on an
        # elastic foundation), so size the edge with that model instead.
        import structure as ST
        t_face = float(np.median(t_h[is_city & ~corner])) / 2   # the skins as sized in the middle of the floor
        need = 0.0
        for name, cs in cases.items():
            if cs["kind"] == "avoidable":
                continue
            Hc = float(res[name]["H"][corner].min())
            foot = min(0.0, Hc / R)                      # inward pull per metre round the drum (negative)
            args = dict(air=cs["air"], spin=cs["spin"])
            eps_t = CF["tension_allow_pa"] * (1.5 if cs["kind"] == "accident" else 1.0) / CF["E_pa"]
            eps_c = CF["compression_allow_pa"] * (1.5 if cs["kind"] == "accident" else 1.0) / CF["E_pa"]
            over = lambda ff: ff["w"][0] / R < -eps_c * 1.001 or ff["w"][0] / R > eps_t * 1.001
            if over(ST.floor_model(t_face, 0.0, foot, 0.0, **args)):
                lo, hi = 0.0, 400.0
                for _ in range(50):
                    mid = (lo + hi) / 2
                    if over(ST.floor_model(t_face, mid, foot, 0.0, **args)): lo = mid
                    else: hi = mid
                need = max(need, hi)
        ring_beam_t = 2 * need * CF["rho"] * STIFF * 2 * math.pi * R / 1000
        t_h = np.where(corner, np.where(is_f, 0.0, t_h), t_h)
        OUT.setdefault("edge_ring_beam_m2", need)
    area_f = float(np.sum(L * ring * is_f)); area_v = float(np.sum(L * ring * is_v)); area_city = float(np.sum(L * ring * is_city))
    hull_kg = np.where(is_f, (t_m + (t_h + np.roll(t_h, -1)) / 2) * CF["rho"] * STIFF, 0.0)
    cab_kg = np.where(is_v, (t_m + (t_h + np.roll(t_h, -1)) / 2) * CB["rho"] * CB["fittings_factor"], 0.0)
    m = {
        "hull carbon (both skins, x1.5)": float(np.sum(hull_kg * L * ring)) / 1000,
        "deck and floor webs": float(np.sum((DECK * is_city + WEBS_FLOOR * is_f) * L * ring)) / 1000,
        "vault glass and frames": float(np.sum(GLASS * is_v * L * ring)) / 1000,
        "vault cell walls": float(np.sum(CELLS * is_v * L * ring)) / 1000,
        "vault cables (meridional and hoop)": float(np.sum(cab_kg * L * ring)) / 1000,
        "solar band": I["solar"]["band_m"] * I["solar"]["kg_m2"] * 2 * math.pi * R / 1000,
        "berths": D["rim_berths"]["count"] * (D["rim_berths"]["cradle_t"] + D["rim_berths"]["tank_t"]),
        "edge rings (beam model)": ring_beam_t,
    }
    struct = sum(m.values())
    water = (water_floor_m * area_f + water_vault_m * area_v) * 1000 / 1000
    A_cross = polygon_area(P)
    air = AIR_RHO * A_cross * 2 * math.pi * float(np.sum(P[:, 0] * ds) / np.sum(ds)) / 1000
    city = CITY * area_city / 1000
    total = struct + water + air + city
    op = res["operating (air, spin, water)"]
    # the largest single hoop ring force (a corner ring shows here)
    H_ring = op["H"]
    k_max = int(np.argmax(np.abs(H_ring)))
    # town: slope of the floor across, height difference, gravity at the edges
    fl = is_city
    e = (P[nxt] - P) / L[:, None]
    slope = np.abs(e[:, 0] / np.where(np.abs(e[:, 1]) > 1e-12, e[:, 1], 1e-12))
    flat_w = float(np.sum(L * (fl & (slope <= SLOPE_OK))))
    floor_w = float(np.sum(L * fl))
    r_fl = rm[fl]
    rise = float(R - r_fl.min())
    g_edge = 0.75 * r_fl.min() / R
    # daylight: the glass the Sun sees through the open end, projected on the end plane
    rv = P[nv, 0]
    r_crown = float(P[:, 0].min())
    r_glass_low = float(rv.max()) if len(rv) else r_crown
    aperture = math.pi * (r_glass_low**2 - r_crown**2)
    # sky hidden: frames and cables (structure.py grid 4.4 %), plus hoop cables
    return {"forces": {k_: {"N_phi_MN": [float(v["N_phi"][is_v].min() / 1e6) if is_v.any() else 0, float(v["N_phi"][is_v].max() / 1e6) if is_v.any() else 0,
                                          float(v["N_phi"][is_f].min() / 1e6), float(v["N_phi"][is_f].max() / 1e6)],
                            "N_theta_MN": [float(v["N_theta"][nv].min() / 1e6) if nv.any() else 0, float(v["N_theta"][nv].max() / 1e6) if nv.any() else 0,
                                           float(v["N_theta"][~nv].min() / 1e6), float(v["N_theta"][~nv].max() / 1e6)],
                            "residual": float(v["residual"])} for k_, v in res.items()},
            "res": res, "masses_t": m, "structure_t": struct, "water_t": water, "air_t": air, "city_t": city, "total_t": total,
            "launches_40t": total / 40, "A_cross_m2": A_cross, "perimeter_m": float(L.sum()), "floor_m": floor_w, "vault_arc_m": float(np.sum(L * is_v)),
            "step_free_m": flat_w, "rise_m": rise, "g_edge": g_edge, "aperture_m2": aperture, "crown_r": r_crown,
            "compression": comp, "max_ring_MN": float(H_ring[k_max] / 1e6), "max_ring_at": [float(P[k_max, 0]), float(P[k_max, 1])],
            "t_m": t_m, "t_h": t_h, "P": P, "lab": lab, "nv": nv, "ds": ds, "area_city_m2": area_city,
            "vault_hoop_cable_cm2_per_m": float(t_h[nv].max() * 1e4) if nv.any() else 0.0,
            "vault_merid_cable_cm2_per_m": float(t_m[is_v].max() * 1e4) if is_v.any() else 0.0}


def ring_dynamics(a_, label):
    """n = 2 ring waves against the Earth's tide, both spin senses."""
    P, ds, t_h, nv = a_["P"], a_["ds"], a_["t_h"], a_["nv"]
    E = np.where(nv, CB["E_pa"], CF["E_pa"])
    k = E * t_h * ds
    rbar = float(np.sum(k * P[:, 0]) / np.sum(k))
    EI = float(np.sum(k * (P[:, 0] - rbar)**2))
    Rm = R
    m = a_["total_t"] * 1000 / (2 * math.pi * Rm)
    T_p = P_AIR * a_["A_cross_m2"]
    n_orb = math.sqrt(3.986004418e14 / (6378137 + 700e3)**3)
    out = {"EI": EI, "m_per_m": m, "T_pressure_N": T_p, "eps": None}
    out["eps"] = ((2**2 - 1) * T_p / Rm**2 + 9 * EI / Rm**4) / (m * OM**2)
    for sense, nm in ((+1, "prograde"), (-1, "retrograde")):
        r = tide_response(m, OM, T_p, EI, Rm, n_orb, sense=sense)
        out[nm] = r
        # lower bound: floor and vault rings do not act together in bending (only the pressure part stiffens)
        out[nm + "_no_composite"] = tide_response(m, OM, T_p, 0.0, Rm, n_orb, sense=sense)
    out["eps_no_composite"] = (2**2 - 1) * T_p / Rm**2 / (m * OM**2)
    # the bending strain this ovalisation gives at the farthest hoop member
    zmax = float(np.max(np.abs(P[:, 0] - rbar)))
    for nm in ("prograde", "retrograde"):
        amp = out[nm]["amp_m"]
        curv = 3 * amp / Rm**2
        out[nm]["strain_far"] = curv * zmax
    return out


def table(rows, title):
    print(f"\n{title}")
    keys = list(rows[0].keys())
    w = [max(len(str(k_)), *(len(str(r[k_])) for r in rows)) for k_ in keys]
    print("  " + "  ".join(str(k_).ljust(w[i]) for i, k_ in enumerate(keys)))
    for r in rows:
        print("  " + "  ".join(str(r[k_]).ljust(w[i]) for i, k_ in enumerate(keys)))


def verify():
    out = {}
    # V1: torus under pressure, membrane theory: N_phi = p a (r + R0)/(2 r), N_theta = p a / 2
    R0, a, p = 571.0, 100.0, P_AIR
    n = 600
    t = np.linspace(0, 2 * np.pi, n, endpoint=False)
    Pt = np.c_[R0 + a * np.cos(t), a * np.sin(t)]
    L = np.linalg.norm(np.roll(Pt, -1, 0) - Pt, axis=1); rm = (Pt[:, 0] + np.roll(Pt, -1, 0)[:, 0]) / 2
    ds = (L + np.roll(L, 1)) / 2
    s = solve_membrane(Pt, p, np.zeros(n), 0.0, flex_edge=L / rm, flex_node=Pt[:, 0] / ds)
    ex = p * a * (s["rm"] + R0) / (2 * s["rm"])
    out["V5 torus under pressure: meridional force"] = (float(s["N_phi"][0]), float(ex[0]), float(np.abs(s["N_phi"] - ex).max() / ex.max()))
    out["V5 torus under pressure: hoop force (worst node)"] = (float(s["N_theta"][np.argmax(np.abs(s["N_theta"] - p * a / 2))]), p * a / 2,
                                                             float(np.abs(s["N_theta"] - p * a / 2).max() / (p * a / 2)))
    # V6: spinning ring of mass only: hoop N = m w^2 r^2 per ring (a free spinning hoop)
    Pr = np.c_[np.r_[np.full(50, R), np.full(50, R - 1)], np.r_[np.linspace(-10, 10, 51)[:-1], np.linspace(10, -10, 51)[:-1]]]
    body = np.r_[np.full(50, 1000.0), np.zeros(50)]
    Lr = np.linalg.norm(np.roll(Pr, -1, 0) - Pr, axis=1); rmr = (Pr[:, 0] + np.roll(Pr, -1, 0)[:, 0]) / 2; dsr = (Lr + np.roll(Lr, 1)) / 2
    s2 = solve_membrane(Pr, 0.0, body, OM, flex_edge=Lr / rmr, flex_node=Pr[:, 0] / dsr)
    tot = float(s2["H"].sum()); exact = float(np.sum(body * Lr * rmr * OM**2 * rmr))
    out["V6 spinning mass: sum of hoop forces against the load"] = (tot, exact, abs(tot - exact) / exact)
    # V7: the lariat - a ring tensioned by its own spin alone has an n = 2 wave that stands still in space
    m_ = 2.6e6
    for N in (48, 96):
        fr = discrete_ring_modes(N, R, m_, OM, 0.0)
        wb = min(fr, key=lambda v: abs(v + 2 * OM))
        out[f"V7 spinning chain ring ({N} beads): backward n=2 wave, rotating frame / Om"] = (wb / OM, -2.0, abs(wb / OM + 2))
    fr = discrete_ring_modes(96, R, m_, OM, 2e4)
    wb = min(fr, key=lambda v: abs(v + 2 * OM)); wf = min(fr, key=lambda v: abs(v - 0.4 * OM))
    ref0 = discrete_ring_modes(96, R, m_, OM, 0.0)
    wb0 = min(ref0, key=lambda v: abs(v + 2 * OM)); wf0 = min(ref0, key=lambda v: abs(v - 0.4 * OM))
    fb, ff = ring_freqs(2, m_, OM, 2e4 * R, 0.0, R)
    out["V8 pressure shift of the backward wave (beads vs formula), / Om"] = ((wb - wb0) / OM, (fb + 2 * OM) / OM, abs((wb - wb0) - (fb + 2 * OM)) / abs(fb + 2 * OM))
    out["V8 pressure shift of the forward wave (beads vs formula), / Om"] = ((wf - wf0) / OM, (ff - 0.4 * OM) / OM, abs((wf - wf0) - (ff - 0.4 * OM)) / abs(ff - 0.4 * OM))
    print("\nVerification against known answers (shell of revolution, spinning ring)")
    for k_, (mv, ev, err) in out.items():
        print(f"  {k_:72s} model {mv:14.6g}  exact {ev:14.6g}  error {err * 100:7.3f} %")
    return {k_: {"model": v[0], "exact": v[1], "error": v[2]} for k_, v in out.items()}


def row(name, a_):
    return {"shape": name, "floor m": f"{a_['floor_m']:.0f}", "step-free m": f"{a_['step_free_m']:.0f}", "rise m": f"{a_['rise_m']:.1f}",
            "g edge": f"{a_['g_edge']:.3f}", "perim m": f"{a_['perimeter_m']:.0f}", "aperture %": f"{a_['aperture_m2'] / BASE_AP * 100:.0f}",
            "struct kt": f"{a_['structure_t'] / 1e3:,.0f}", "water Mt": f"{a_['water_t'] / 1e6:.2f}", "total Mt": f"{a_['total_t'] / 1e6:.2f}",
            "t per m2 town": f"{a_['total_t'] / a_['area_city_m2']:.1f}", "vault comp MN/m": f"{max(a_['compression']['vault_meridional'], a_['compression']['vault_hoop']) / 1e6:.2f}",
            "biggest ring MN": f"{a_['max_ring_MN']:,.0f}"}


BASE_AP = 1.0


def main():
    global BASE_AP
    OUT["verification"] = verify()
    shapes = {}
    base = analyse(*shape_d(100.0), beam_corner=True)
    BASE_AP = base["aperture_m2"]
    shapes["flat floor + half-circle vault (today)"] = base
    for a in (100.0, 130.0, 160.0, 200.0, 250.0):
        shapes[f"cradle tube a={a:.0f} m, floor 200 m"] = analyse(*shape_tube(a, W_FLOOR))
    for a in (100.0, 150.0):
        # the floor kept to the part a town can use: edges at most 1:8 (ramps), the rest glass
        arc_ok = 2 * a * math.asin(1 / math.sqrt(1 + 8**2))
        shapes[f"cradle tube a={a:.0f} m, floor {arc_ok:.0f} m (edges 1:8)"] = analyse(*shape_tube(a, arc_ok))
    for h in (70.0, 50.0):
        shapes[f"flat floor + lower vault, rise {h:.0f} m"] = analyse(*shape_d(h), beam_corner=True)
    rows = [row(k_, v) for k_, v in shapes.items()]
    table(rows, "Shapes compared (two sections; 5 m of water on every surface; aperture = glass the Sun sees through the open end, today = 100 %)")
    OUT["shapes"] = {k_: {kk: v[kk] for kk in ("masses_t", "structure_t", "water_t", "air_t", "city_t", "total_t", "launches_40t", "A_cross_m2",
                                               "perimeter_m", "floor_m", "vault_arc_m", "step_free_m", "rise_m", "g_edge", "aperture_m2",
                                               "crown_r", "compression", "max_ring_MN", "max_ring_at", "forces", "area_city_m2",
                                               "vault_hoop_cable_cm2_per_m", "vault_merid_cable_cm2_per_m")} for k_, v in shapes.items()}

    # load cases for today's shape and the best cradle
    for nm in ("flat floor + half-circle vault (today)", "cradle tube a=100 m, floor 200 m"):
        a_ = shapes[nm]
        print(f"\nLoad cases: {nm}  (MN/m; vault [min, max], floor/sides [min, max])")
        for k_, v in a_["forces"].items():
            print(f"  {k_:42s} meridional vault {v['N_phi_MN'][0]:7.2f}..{v['N_phi_MN'][1]:6.2f}  floor {v['N_phi_MN'][2]:7.2f}..{v['N_phi_MN'][3]:6.2f}   "
                  f"hoop vault {v['N_theta_MN'][0]:7.2f}..{v['N_theta_MN'][1]:6.2f}  floor {v['N_theta_MN'][2]:8.2f}..{v['N_theta_MN'][3]:7.2f}  (residual {v['residual']:.1e})")
        print("  masses (t): " + ", ".join(f"{k_} {v:,.0f}" for k_, v in a_["masses_t"].items()))
        print(f"  vault cables: meridional up to {a_['vault_merid_cable_cm2_per_m']:.1f} cm2/m, hoop up to {a_['vault_hoop_cable_cm2_per_m']:.1f} cm2/m; "
              f"biggest ring force {a_['max_ring_MN']:,.0f} MN at r {a_['max_ring_at'][0]:.0f} m, z {a_['max_ring_at'][1]:.0f} m")

    # weight levers on the recommended shape
    rec_name = "flat floor + half-circle vault (today)"
    rec = shapes[rec_name]
    lev = {}
    # dose: 5 m water equivalent counts what already lies in the way (areal density)
    floor_eq = (CITY + DECK + WEBS_FLOOR + rec["masses_t"]["hull carbon (both skins, x1.5)"] * 1000 / max(1.0, rec["area_city_m2"])) / 1000
    vault_eq = (GLASS + CELLS) / 1000
    lev["dose: count city, hull and glass toward the 5 m"] = analyse(*shape_d(100.0), beam_corner=True, water_floor_m=5.0 - floor_eq, water_vault_m=5.0 - vault_eq)
    lev["hoop carbon at 800 MPa (T1100-class, hoop wound)"] = analyse(*shape_d(100.0), beam_corner=True, sigma_hoop=800e6)
    lev["both"] = analyse(*shape_d(100.0), beam_corner=True, water_floor_m=5.0 - floor_eq, water_vault_m=5.0 - vault_eq, sigma_hoop=800e6)
    print(f"\nWeight levers on '{rec_name}' (total {rec['total_t'] / 1e6:.3f} Mt)")
    for k_, v in lev.items():
        print(f"  {k_:52s} total {v['total_t'] / 1e6:.3f} Mt ({(v['total_t'] - rec['total_t']) / 1e3:+,.0f} kt), structure {v['structure_t'] / 1e3:,.0f} kt, water {v['water_t'] / 1e6:.3f} Mt")
    print(f"  (water equivalents counted: floor {floor_eq:.2f} m, vault {vault_eq:.2f} m)")
    OUT["levers"] = {k_: {"total_t": v["total_t"], "structure_t": v["structure_t"], "water_t": v["water_t"], "masses_t": v["masses_t"]} for k_, v in lev.items()}
    OUT["levers_water_equivalent_m"] = {"floor": floor_eq, "vault": vault_eq}

    # ring against the tide
    print("\nThe drum ring against the Earth's tide (n = 2 waves, gyroscopic, the 'lariat' spin term)")
    dyn = {}
    for nm in ("flat floor + half-circle vault (today)", "cradle tube a=100 m, floor 200 m"):
        r = ring_dynamics(shapes[nm], nm)
        dyn[nm] = r
        print(f"  {nm:44s} eps {r['eps']:.3f}; prograde spin: forcing {r['prograde']['w_force'] / OM:+.4f} Om, wave {r['prograde']['w_back'] / OM:+.4f} Om, "
              f"{r['prograde']['amp_m']:.2f} m (strain {r['prograde']['strain_far'] * 1e6:.0f} microstrain); retrograde: "
              f"{r['retrograde']['amp_m']:.2f} m ({r['retrograde']['detune'] * 100:+.1f} % from the wave)")
        print(f"  {'':44s} if floor and vault rings do not act together: eps {r['eps_no_composite']:.3f}; prograde {r['prograde_no_composite']['amp_m']:.2f} m "
              f"({r['prograde_no_composite']['detune'] * 100:+.1f} % from the wave), retrograde {r['retrograde_no_composite']['amp_m']:.2f} m "
              f"({r['retrograde_no_composite']['detune'] * 100:+.1f} %); floor bending strain {3 * r['retrograde_no_composite']['amp_m'] / R**2 * 2.5 * 1e6:.0f} microstrain")
    # where would resonance be? eps at which a retrograde spin meets the wave
    n_orb = math.sqrt(3.986004418e14 / (6378137 + 700e3)**3)
    print(f"  resonance needs the drum to spin against its orbit and eps = {6 * n_orb / OM:.3f}; with the same sense as the orbit there is none")
    OUT["ring"] = {k_: {"eps": v["eps"], "eps_no_composite": v["eps_no_composite"], "EI": v["EI"], "m_per_m": v["m_per_m"], "T_pressure_N": v["T_pressure_N"],
                        **{nm: {kk: float(vv) for kk, vv in v[nm].items()} for nm in ("prograde", "retrograde", "prograde_no_composite", "retrograde_no_composite")}}
                   for k_, v in dyn.items()}
    OUT["ring_resonance_eps_retrograde"] = 6 * n_orb / OM

    # what the next item needs: recommended geometry and numbers
    Prec, labrec = shape_d(100.0)
    best = lev["both"]
    OUT["recommended"] = {"shape": rec_name, "floor_width_m": W_FLOOR, "vault": "half circle, radius 100 m, rise 100 m", "fillet_radius_m": 0.0,
                          "floor_flat_width_m": rec["step_free_m"], "masses_t": rec["masses_t"], "structure_t": rec["structure_t"],
                          "water_t": rec["water_t"], "total_t": rec["total_t"], "launches_40t": rec["launches_40t"],
                          "vault_hoop_cable_cm2_per_m": rec["vault_hoop_cable_cm2_per_m"], "vault_merid_cable_cm2_per_m": rec["vault_merid_cable_cm2_per_m"],
                          "with_levers": {"total_t": best["total_t"], "structure_t": best["structure_t"], "water_t": best["water_t"], "launches_40t": best["launches_40t"]}}
    (ROOT / "sim/cradle_results.json").write_text(json.dumps(OUT, indent=1, default=float), encoding="utf-8")
    print("\nwrote sim/cradle_results.json")


if __name__ == "__main__":
    main()
