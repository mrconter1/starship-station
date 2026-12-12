"""Structural integrity of the design 5 drum with the 5 m water shield.

    python sim/structure.py            # prints the tables, writes sim/results.json

Concept-level: linear elastic, thin-shell and plate theory, three small numerical
models (sim/fem.py). Inputs from station/drum5.json and sim/inputs.json. What it
does and does not cover: docs/structure-2026-12-12.md.

Frame: the drum turns about z. "Down" for the town is outward, away from the axis.
In the vault's cross-section, z runs along the drum axis and y up toward the axis
(y = 0 on the floor). Angles phi on the vault run from 0 at a foot to pi/2 at the
crown.
"""
import json
import math
from pathlib import Path

import numpy as np

from fem import frame2d, beam_on_foundation, cable_dr

ROOT = Path(__file__).resolve().parent.parent
D = json.loads((ROOT / "station/drum5.json").read_text(encoding="utf-8"))
I = json.loads((ROOT / "sim/inputs.json").read_text(encoding="utf-8"))
OUT = {}

G0 = 9.80665
R = D["radius_m"]                                  # floor radius
W = D["spin_rpm"] * 2 * math.pi / 60               # spin, rad/s
NSEC = I["sections"]
LEN = NSEC * D["section_length_m"]                 # drum length, 200 m
A_V = LEN / 2                                      # vault radius (half circle), 100 m
P_AIR = D["atmosphere_kpa"] * 1000
SH = I["shield"]
H_V = SH["vault_water_m"]                          # gap between the vault skins
H_F = SH["floor_water_m"]                          # depth of the tanks under the floor
RHO_W = SH["water_kg_m3"]
P_PAD = SH["pad_pressure_pa"]
MAT = I["materials"]
CF, CB, GL = MAT["cfrp_hull"], MAT["cfrp_cable"], MAT["glass"]
VA = I["vault"]
CIRC = 2 * math.pi * R
g_at = lambda r: W**2 * r                          # spin gravity at radius r
G_FLOOR = g_at(R)
V_RIM = W * R


def fmt(x, d=2):
    return f"{x:,.{d}f}"


# ---------------------------------------------------------------------------
# 0. Checks of the numerical tools against known answers
# ---------------------------------------------------------------------------
def ring_nodes(n, r):
    th = np.linspace(0, 2 * np.pi, n, endpoint=False)
    return np.c_[r * np.cos(th), r * np.sin(th)], th


def verify():
    res = {}
    # V1: thin pressurised spinning ring. Outward load per length q = p + m w^2 r;
    # exact hoop tension N = q r (membrane).
    r, p, m, EA, EI = 671.0, 56.5e3, 400.0, 1e10, 1e9
    q = p + m * W**2 * r
    n = 360
    xy, th = ring_nodes(n, r)
    seg = 2 * np.pi * r / n
    loads = np.zeros((n, 3)); loads[:, 0] = q * seg * np.cos(th); loads[:, 1] = q * seg * np.sin(th)
    elems = [(i, (i + 1) % n, EA, EI) for i in range(n)]
    # remove rigid-body motion: fix x,y of node 0 and x of node n/4 (loads are self-equilibrated)
    u, f, _ = frame2d(xy, elems, loads, fixed=[0, 1, 3 * (n // 4)])
    N_fem = np.mean([e[0] for e in f]); N_exact = q * r
    res["V1 spinning pressurised ring: hoop N"] = (N_fem, N_exact)
    # same with the axisymmetric shell model: w = q/k, N = E t w / r
    E, t = 110e9, 0.1
    k = E * t / r**2
    xs, w, xm, M, V = beam_on_foundation(200, 200, E * t**3 / 12, k, lambda x: q)
    res["V1b cylinder (beam on foundation): hoop N"] = (E * t * w[100] / r, N_exact)
    # V2: thin ring pinched by two opposite forces P (Roark, Table 9.2 case 1):
    # M at the load = P r / pi, change of diameter along the load = (pi/4 - 2/pi) P r^3 / EI
    P = 1e6
    loads = np.zeros((n, 3)); loads[0, 0] = -P; loads[n // 2, 0] = P
    u, f, _ = frame2d(xy, elems, loads, fixed=[1, 3 * (n // 2) + 1, 3 * (n // 4)])
    M_load = abs(f[0][2]); M_exact = P * r / math.pi
    dd = abs(u[0, 0] - u[n // 2, 0]); dd_exact = (math.pi / 4 - 2 / math.pi) * P * r**3 / EI
    res["V2 pinched ring: moment at the load"] = (M_load, M_exact)
    res["V2 pinched ring: change of diameter"] = (dd, dd_exact)
    # V3: edge load P on a long beam on a foundation (Hetenyi): w(0) = 2 P beta / k,
    # |M| max = (P / beta) e^(-pi/4) sin(pi/4)
    EI3, k3, P3 = 5.7e10, 2.0e4, 5.65e6
    beta = (k3 / (4 * EI3))**0.25
    xs, w, xm, M, V = beam_on_foundation(2000, 4000, EI3, k3, lambda x: 0.0, end_forces=(P3, 0))
    res["V3 edge-loaded cylinder: edge displacement"] = (w[0], 2 * P3 * beta / k3)
    res["V3 edge-loaded cylinder: largest moment"] = (np.abs(M).max(), P3 / beta * math.exp(-math.pi / 4) * math.sin(math.pi / 4))
    # V4: cable net strip under uniform normal pressure (geometric nonlinear, tension
    # only). Exact: a circular arc, tension T = p r everywhere.
    span, pc, EAc = 200.0, 56.5e3, 5.65e6 * 2.5 / 1.5e9 * 150e9 / 2.5   # one metre of net
    def press(Pts, tang):
        t_ = tang / np.linalg.norm(tang, axis=1)[:, None]
        nrm = np.c_[-t_[:, 1], t_[:, 0]]
        seglen = np.zeros(len(Pts))
        d = np.linalg.norm(Pts[1:] - Pts[:-1], axis=1)
        seglen[:-1] += d / 2; seglen[1:] += d / 2
        return pc * seglen[:, None] * nrm
    Pts, T, its = cable_dr(np.array([-span / 2, 0.0]), np.array([span / 2, 0.0]), 200, EAc, press)
    # radius from three points of the found shape
    a_, b_, c_ = Pts[0], Pts[100], Pts[-1]
    A = np.array([[2 * (b_[0] - a_[0]), 2 * (b_[1] - a_[1])], [2 * (c_[0] - a_[0]), 2 * (c_[1] - a_[1])]])
    bb = np.array([b_ @ b_ - a_ @ a_, c_ @ c_ - a_ @ a_])
    ctr = np.linalg.solve(A, bb)
    rr = np.linalg.norm(Pts - ctr, axis=1)
    res["V4 cable under pressure: tension vs p r"] = (T.mean(), pc * rr.mean())
    res["V4 cable under pressure: spread of radius (max-min)/mean"] = ((rr.max() - rr.min()) / rr.mean(), 0.0)
    out = {}
    print("\nVerification against known answers")
    for k_, (a1, b1) in res.items():
        err = abs(a1 - b1) / abs(b1) if b1 else abs(a1)
        out[k_] = {"model": a1, "exact": b1, "error": err}
        print(f"  {k_:58s} model {a1:14.5g}  exact {b1:14.5g}  error {err * 100:7.3f} %")
    return out


# ---------------------------------------------------------------------------
# 1. Vault panes and water cells
# ---------------------------------------------------------------------------
def pane_allow():
    """Largest net pressure on a long pane spanning its short side b between two
    cables: sigma = 0.75 q b^2 / t^2 (long, simply supported plate)."""
    b, t = VA["pane_short_m"], VA["glass_m"]
    return GL["tension_allow_pa"] * t**2 / (0.75 * b**2)


def cell_layout():
    """March up from each foot: each water cell is as tall along the arch as the
    panes allow. Pressure in a cell: pad + rho g (depth below the cell's highest
    water). Inner pane: water above, air below; outer pane: water inside, vacuum."""
    q_ok = pane_allow()
    a, h = A_V, H_V
    cells, phi = [], 0.0
    while phi < math.pi / 2 - 1e-9:
        lo, hi = 0.0, min(VA["cell_along_arc_max_m"] / a, math.pi / 2 - phi)
        def worst(dphi):
            p1, p2 = phi, phi + dphi
            ytop = (a + h) * math.sin(p2)
            yin = a * math.sin(p1)
            g = g_at(R - (a + h / 2) * math.sin((p1 + p2) / 2))
            p_in = P_PAD + RHO_W * g * (ytop - yin)                          # on the inner skin at the cell's foot
            p_out = P_PAD + RHO_W * g * (ytop - (a + h) * math.sin(p1))      # on the outer skin there
            p_in_top = P_PAD + RHO_W * g * max(0.0, ytop - a * math.sin(p2))
            inner = max(abs(p_in - P_AIR), abs(p_in_top - P_AIR))
            return max(inner, p_out), inner, p_out
        if worst(hi)[0] <= q_ok:
            d = hi
        else:
            for _ in range(60):
                mid = (lo + hi) / 2
                if worst(mid)[0] <= q_ok: lo = mid
                else: hi = mid
            d = lo
            if d * a < 0.5:
                raise SystemExit("water cells would be under 0.5 m: panes cannot hold this water at all")
        w, inn, out = worst(d)
        cells.append({"phi0_deg": math.degrees(phi), "len_m": d * a, "inner_net_kpa": inn / 1e3, "outer_kpa": out / 1e3})
        phi += d
    n_half = len(cells)
    return cells, n_half, q_ok


# ---------------------------------------------------------------------------
# 2. The vault as a sandwich arch: two cable nets 5 m apart, water and glass between
# ---------------------------------------------------------------------------
def vault_masses(web_area_per_m2, cable_kg_m2):
    a_m = A_V + H_V / 2
    glass = 2 * (VA["glass_m"] * GL["rho"]) + 2 * VA["frames_kg_m2"]      # per m2 of mid-surface (inner + outer skin average out)
    water = H_V * RHO_W
    webs = web_area_per_m2 * MAT["web_glass_m"] * GL["rho"]
    return {"glass_and_frames": glass, "water": water, "webs": webs, "cables": cable_kg_m2,
            "total": glass + water + webs + cable_kg_m2}


def vault_arch(case, A_face, web_area, n_el=180, extra=None, E_face=None, face_kg_m2=None):
    """Plane frame model of the vault cross-section, per radian of the drum.
    case: dict(air=bool, spin=bool, water=1.0 fraction or 'left' for half drained).
    A_face: cable area per metre round the drum in each net (m2/m)."""
    a_m = A_V + H_V / 2
    phis = np.linspace(0, math.pi, n_el + 1)
    xy = np.c_[-a_m * np.cos(phis), a_m * np.sin(phis)]
    rad = R - xy[:, 1]                                       # distance from the drum axis
    E = E_face or CB["E_pa"]
    elems = []
    for e in range(n_el):
        rr = (rad[e] + rad[e + 1]) / 2
        EA = E * 2 * A_face * rr
        EI = E * A_face * H_V**2 / 2 * rr
        elems.append((e, e + 1, EA, EI))
    cable_kg = face_kg_m2 if face_kg_m2 is not None else 2 * A_face * CB["rho"] * CB["fittings_factor"]
    m = vault_masses(web_area, cable_kg)
    loads = np.zeros((n_el + 1, 3))
    ds = a_m * (phis[1] - phis[0])
    for i, ph in enumerate(phis):
        wgt = ds if 0 < i < n_el else ds / 2
        nrm = np.array([-math.cos(ph), math.sin(ph)])
        f = np.zeros(2)
        if case.get("air", True):
            f += P_AIR * (A_V / a_m) * nrm
        if case.get("spin", True):
            mass = m["glass_and_frames"] + m["webs"] + m["cables"]
            wf = case.get("water", 1.0)
            if wf == "left":
                wf = 1.0 if ph > math.pi / 2 else 0.0
            mass += m["water"] * wf
            f += np.array([0.0, -mass * g_at(rad[i])])
        if extra:
            f += extra(ph)
        loads[i, :2] = f * wgt * rad[i]
    fixed = [0, 1, 3 * n_el, 3 * n_el + 1]                    # pinned feet
    u, forces, react = frame2d(xy, elems, loads, fixed)
    Nn = np.array([fo[0] for fo in forces])
    Mm = np.array([(fo[2] + fo[4]) / 2 for fo in forces])
    rr = (rad[:-1] + rad[1:]) / 2
    F_in = (Nn / 2 - Mm / H_V) / rr                          # per metre round the drum
    F_out = (Nn / 2 + Mm / H_V) / rr
    return {"phi": (phis[:-1] + phis[1:]) / 2, "N": Nn / rr, "M": Mm / rr, "F_in": F_in, "F_out": F_out,
            "u": u, "react_left": react[0, :2] / R, "react_right": react[-1, :2] / R, "mass": m,
            "defl_max": np.abs(u[:, :2]).max()}


def size_vault(web_area):
    """Cable area per net so the largest face tension is at the working stress."""
    A = P_AIR * A_V / 2 / CB["working_pa"]
    for _ in range(30):
        r = vault_arch({"air": True, "spin": True}, A, web_area)
        Fmax = max(r["F_in"].max(), r["F_out"].max())
        A_new = Fmax / CB["working_pa"]
        if abs(A_new - A) / A < 1e-4:
            break
        A = A_new
    return A, r


# ---------------------------------------------------------------------------
# 3. The floor: hull, 5 m of water in tanks, outer tank wall - an axisymmetric sandwich shell
# ---------------------------------------------------------------------------
def floor_model(t_face, ring_area, foot_out, foot_axial, vault_mass_kg_m2_floor=0.0, air=True, n_el=400, extra_q=0.0, spin=True):
    """Beam on elastic foundation along the axis (x = 0..LEN). Two skins t_face each,
    H_F apart. foot_out: outward line load at each end from the vault feet (N/m).
    Returns a dict with hoop force, bending, displacements and the loads used."""
    E = CF["E_pa"]
    t_tot = 2 * t_face
    k = E * t_tot / R**2
    EI = E * t_face * H_F**2 / 2 / (1 - CF["nu"]**2)
    hull = t_face * CF["rho"] * I["hull"]["stiffener_factor"] * 2 + I["hull"]["deck_kg_m2"]
    webs = (H_F / I["hull"]["web_spacing_axial_m"] + H_F / I["hull"]["web_spacing_around_m"]) * MAT["floor_web_cfrp_m"] * CF["rho"]
    water = H_F * RHO_W * (R + H_F / 2) / R
    city = D["city_load_kg_m2"]
    solar = I["solar"]["band_m"] * I["solar"]["kg_m2"] / LEN
    m = hull + webs + water + city + solar + vault_mass_kg_m2_floor
    q = (P_AIR if air else 0.0) + (m * G_FLOOR if spin else 0.0) + extra_q
    k_ring = E * ring_area / R**2
    xs, w, xm, M, V = beam_on_foundation(LEN, n_el, EI, k, lambda x: q, end_forces=(foot_out, foot_out),
                                         end_springs=(k_ring, k_ring))
    N_hoop = E * t_tot * w / R                      # total over both skins, N per metre along the axis
    return {"x": xs, "w": w, "N_hoop": N_hoop, "xm": xm, "M": M, "V": V, "q": q, "k": k, "EI": EI,
            "beta": (k / (4 * EI))**0.25, "masses": {"hull_skins": hull, "webs": webs, "water": water, "city": city,
                                                    "solar": solar}, "N_axial": foot_axial,
            "ring_force": E * ring_area * np.array([w[0], w[-1]]) / R}


# ---------------------------------------------------------------------------
# 4. The drum ring in its own plane: a Starship caught at a berth
# ---------------------------------------------------------------------------
def ring_catch(EI_ring, EA_ring, m_per_m, P, n=720):
    xy, th = ring_nodes(n, R)
    seg = CIRC / n
    elems = [(i, (i + 1) % n, EA_ring, EI_ring) for i in range(n)]
    M_tot = m_per_m * CIRC
    a = P / M_tot                                           # the whole drum accelerates (inertia relief)
    loads = np.zeros((n, 3))
    loads[0, 0] += P                                        # the cradle is pulled outward by the ship (+x)
    loads[:, 0] -= m_per_m * seg * a
    u, f, react = frame2d(xy, elems, loads, fixed=[1, 3 * (n // 2) + 1, 3 * (n // 4)])
    Ms = np.array([(e[2] + e[4]) / 2 for e in f])
    rel = u[:, :2] - u[:, :2].mean(axis=0)
    return {"M_max": np.abs(Ms).max(), "defl": np.abs(rel).max(), "react": np.abs(react).max()}


def ring_k(nn, EI_ring, T_press, m_per_m):
    """Radial stiffness per unit length of a ring for an inextensional mode cos(n theta):
    bending, plus the stiffening of the pressure part of the hoop tension, plus the spin:
    spin tension stiffens by m W^2 (n^2-1) and the centrifugal force softens by m W^2."""
    return (nn**2 - 1)**2 * EI_ring / R**4 + (nn**2 - 1) * T_press / R**2 + m_per_m * W**2 * (nn**2 - 2)


def ring_point_load(P, EI_ring, T_press, m_per_m, nmax=400):
    """Radial displacement and bending under the load of a point force P balanced by the
    drum's inertia (Fourier series over the inextensional modes n >= 2)."""
    w0 = sum(P / (math.pi * R) / ring_k(nn, EI_ring, T_press, m_per_m) for nn in range(2, nmax))
    M0 = sum(EI_ring * (nn**2 - 1) / R**2 * P / (math.pi * R) / ring_k(nn, EI_ring, T_press, m_per_m) for nn in range(2, nmax))
    return w0, M0


def ring_modes(EI_ring, T_press, m_per_m, nmax=6):
    """In-plane modes in the turning frame: omega_n^2 = n^2 k_n / (m (n^2+1)); the Coriolis
    force splits each into forward and backward waves about +-2 n W / (n^2+1)."""
    out = []
    for nn in range(2, nmax + 1):
        om = math.sqrt(nn**2 * ring_k(nn, EI_ring, T_press, m_per_m) / (m_per_m * (nn**2 + 1)))
        sp = 2 * nn * W / (nn**2 + 1)
        out.append({"n": nn, "f_hz": om / (2 * math.pi), "f_lo_hz": (om - sp) / (2 * math.pi), "f_hi_hz": (om + sp) / (2 * math.pi)})
    return out


# ---------------------------------------------------------------------------
def main():
    OUT["verification"] = verify()

    # --- 1. panes and cells
    cells, n_half, q_ok = cell_layout()
    arc_half = math.pi * A_V / 2
    web_area = H_V * (2 * n_half) / (math.pi * A_V) + H_V / VA["pane_long_m"]   # cell walls along + across, per m2
    print(f"\n1. Vault panes and water cells (pane 2.5 m span, 50 mm, 100 MPa): net pressure allowed {q_ok / 1e3:.1f} kPa")
    print(f"   {n_half} cells from each foot to the crown; shortest {min(c['len_m'] for c in cells):.2f} m at the foot, "
          f"longest {max(c['len_m'] for c in cells):.2f} m near the crown; glass cell walls {web_area:.2f} m2 per m2 of vault")
    for c in cells[:3] + cells[-2:]:
        print(f"     from {c['phi0_deg']:5.1f} deg: {c['len_m']:5.2f} m, inner pane net {c['inner_net_kpa']:5.1f} kPa, outer {c['outer_kpa']:5.1f} kPa")
    OUT["cells"] = {"per_half": n_half, "allowed_kpa": q_ok / 1e3, "cells": cells, "web_area_per_m2": web_area}

    # --- 2. vault arch
    A_face, op = size_vault(web_area)
    vm = op["mass"]
    print(f"\n2. Vault sandwich arch (two cable nets {H_V} m apart, pinned at the floor, per metre round the drum)")
    print(f"   cables sized at {CB['working_pa'] / 1e9:.1f} GPa: {A_face * 1e4:.1f} cm2 per metre in each net "
          f"(single net today: {P_AIR * A_V / CB['working_pa'] * 1e4:.1f} cm2/m)")
    print(f"   mass per m2 of vault: glass and frames {vm['glass_and_frames']:.0f}, water {vm['water']:.0f}, glass cell walls "
          f"{vm['webs']:.0f}, cables {vm['cables']:.0f} = {vm['total']:.0f} kg/m2")
    cases = {
        "operating (air, spin, water)": ({"air": True, "spin": True}, "operating"),
        "construction: air, no spin": ({"air": True, "spin": False}, "operating"),
        "spinning, vault water not yet in": ({"air": True, "spin": True, "water": 0.0}, "operating"),
        "air lost while spinning": ({"air": False, "spin": True}, "accident"),
        "half the vault water drained": ({"air": True, "spin": True, "water": "left"}, "accident"),
    }
    # panes can carry compression in the plane of the arch where a net goes slack:
    # long pane, loaded edges 2.5 m, unloaded long edges on the cables: plate buckling k = 4
    s_cr = 4 * math.pi**2 * GL["E_pa"] * VA["glass_m"]**2 / (12 * (1 - GL["nu"]**2) * VA["pane_short_m"]**2)
    comp_cap = 2 * min(s_cr / I["safety"]["buckling_factor"], GL["compression_allow_pa"]) * VA["glass_m"]
    vault_cases = {}
    print(f"   {'case':36s} {'kind':9s} {'N MN/m':>7s} {'M MNm/m':>8s} {'inner net MN/m':>15s} {'outer net MN/m':>15s} {'defl m':>6s}  verdict")
    worst_comp = {"operating": 0.0, "accident": 0.0}
    for name, (cs, kind) in cases.items():
        r = vault_arch(cs, A_face, web_area)
        fi, fo = r["F_in"], r["F_out"]
        cap_t = A_face * (CB["working_pa"] if kind == "operating" else CB["ultimate_pa"])
        worst_t = max(fi.max(), fo.max())
        worst_c = min(fi.min(), fo.min())
        worst_comp[kind] = max(worst_comp[kind], -worst_c)
        verdict = []
        if worst_t > cap_t * 1.0001:
            verdict.append(f"net over its {'working' if kind == 'operating' else 'ultimate'} stress x{worst_t / cap_t:.2f}")
        if worst_c < 0:
            verdict.append(f"a net goes slack: {-worst_c / 1e6:.2f} MN/m of compression, glass panes can take {comp_cap / 2 / 1e6:.2f}"
                           + (" - FAILS" if -worst_c > comp_cap / 2 else ""))
        vault_cases[name] = {"kind": kind, "N_max": r["N"].max(), "N_min": r["N"].min(), "M_absmax": np.abs(r["M"]).max(),
                             "F_in": [fi.min(), fi.max()], "F_out": [fo.min(), fo.max()], "defl_m": r["defl_max"],
                             "foot_out_N_per_m": r["react_left"][1], "foot_axial_N_per_m": r["react_left"][0],
                             "case": cs, "verdict": "; ".join(verdict) or "ok"}
        print(f"   {name:36s} {kind:9s} {r['N'].max() / 1e6:7.2f} {np.abs(r['M']).max() / 1e6:8.2f} "
              f"{fi.min() / 1e6:7.2f}..{fi.max() / 1e6:6.2f} {fo.min() / 1e6:7.2f}..{fo.max() / 1e6:6.2f} {r['defl_max']:6.2f}  "
              f"{'; '.join(verdict) or 'ok'}")

    # The fix: compression ribs along the arch in both skins (the cable lines become carbon
    # box ribs, every 2.5 m round the drum), braced by the cell walls. Sized for the larger of
    # operating x1.5 (buckling) and accident x1.0; a rib's buckling length is the longest cell.
    rib_sp = VA["pane_short_m"]
    L_b = max(c["len_m"] for c in cells)
    P_rib = rib_sp * max(worst_comp["operating"] * I["safety"]["buckling_factor"], worst_comp["accident"])
    P_t = rib_sp * max(max(vc["F_in"][1], vc["F_out"][1]) for vc in vault_cases.values() if vc["kind"] == "operating")
    best = None
    for depth in np.linspace(0.2, 3.0, 141):              # radial depth of the rib (edge-on to the view)
        width = depth / 4                                  # 4:1 box, thin side toward the eye
        for tw in np.linspace(0.004, 0.20, 393):
            Ab = 2 * (depth + width) * tw
            Ib = (width * depth**3 - (width - 2 * tw) * (depth - 2 * tw)**3) / 12 if width > 2 * tw else None
            Ib_w = (depth * width**3 - (depth - 2 * tw) * (width - 2 * tw)**3) / 12 if width > 2 * tw else None
            if not Ib:
                continue
            # buckling: in the plane of the skin (weak axis, braced every 2.5 m by the panes' frames
            # only if they can; take the cell length for both axes to stay safe) and out of it
            P_cr = math.pi**2 * CF["E_pa"] * min(Ib, Ib_w * 4) / L_b**2   # weak axis held at quarter points by pane frames
            if P_cr < P_rib or Ab * CF["compression_allow_pa"] < P_rib / I["safety"]["buckling_factor"] or Ab * CF["tension_allow_pa"] < P_t:
                continue
            # local buckling of the box's widest wall (plate, simply supported edges, k = 4)
            s_loc = 4 * math.pi**2 * CF["E_pa"] * (tw / depth)**2 / (12 * (1 - CF["nu"]**2))
            if s_loc < P_rib / Ab:
                continue
            if best is None or Ab < best[0]:
                best = (Ab, depth, width, tw, P_cr)
    Ab, depth, width, tw, P_cr = best
    rib_kg_m2 = 2 * Ab * CF["rho"] / rib_sp                 # both skins, per m2 of vault
    block = width / rib_sp
    # deflection with the ribs as the faces (carbon E, much stiffer than the cables)
    A_rib_per_m = Ab / rib_sp
    rr_ = vault_arch({"air": True, "spin": True}, A_rib_per_m, web_area, E_face=CF["E_pa"], face_kg_m2=rib_kg_m2)
    print(f"   fix: carbon box ribs along the arch in both skins every {rib_sp} m (in place of cables): "
          f"{depth * 100:.0f} x {width * 100:.0f} cm, wall {tw * 1000:.0f} mm, {Ab * 1e4:.0f} cm2; {rib_kg_m2:.0f} kg/m2 of vault "
          f"(cables {2 * A_face * CB['rho'] * CB['fittings_factor']:.0f}); they hide {block * 100:.0f} % of the sky seen straight up; "
          f"arch deflection {rr_['defl_max']:.2f} m")
    OUT["vault_ribs"] = {"depth_m": depth, "width_m": width, "wall_m": tw, "area_m2": Ab, "kg_m2": rib_kg_m2, "P_design_N": P_rib,
                         "P_cr_N": P_cr, "buckling_length_m": L_b, "sky_hidden": block, "defl_m": rr_["defl_max"]}
    OUT["vault"] = {"A_face_m2_per_m": A_face, "mass_kg_m2": vm, "cases": vault_cases, "pane_compression_cap_N_per_m": comp_cap}
    rib_mass_kg_m2 = rib_kg_m2

    # Without the sandwich: the single cable net of today with 5 m of water laid on it,
    # found as a tension-only net (geometric nonlinear). Its shape leaves the half circle.
    EAc = CB["E_pa"] * P_AIR * A_V / CB["working_pa"]
    m_single = VA["glass_m"] * GL["rho"] * 2 + 2 * VA["frames_kg_m2"] + H_V * RHO_W
    def load_single(Pts, tang):
        t_ = tang / np.linalg.norm(tang, axis=1)[:, None]
        nrm = np.c_[-t_[:, 1], t_[:, 0]]
        d = np.linalg.norm(Pts[1:] - Pts[:-1], axis=1)
        sl = np.zeros(len(Pts)); sl[:-1] += d / 2; sl[1:] += d / 2
        g = g_at(R - Pts[:, 1])
        return P_AIR * sl[:, None] * nrm + np.c_[np.zeros(len(Pts)), -m_single * g * sl]
    Pts, T, its = cable_dr(np.array([-A_V, 0.0]), np.array([A_V, 0.0]), 200, EAc, load_single)
    crown = Pts[:, 1].max()
    OUT["single_net_with_water"] = {"crown_m": crown, "tension_MN_per_m": [T.min() / 1e6, T.max() / 1e6], "iterations": its}
    print(f"   why: a tension-only net carrying air and the water settles at a crown of only {crown:.1f} m (the half circle "
          f"is {A_V:.0f} m), tension {T.min() / 1e6:.2f} to {T.max() / 1e6:.2f} MN/m. The water is almost as heavy as the air "
          f"pushes, so the shape that stays in tension is a shallow arch; keeping the {A_V:.0f} m half circle needs bending, "
          f"which the two skins can only give if they also take compression")

    # --- 3. floor
    foot_out = vault_cases["operating (air, spin, water)"]["foot_out_N_per_m"]
    foot_ax = vault_cases["operating (air, spin, water)"]["foot_axial_N_per_m"]
    # size the skins for the middle of the floor, then look at the edges
    t = 0.05
    for _ in range(50):
        fm = floor_model(t, 0.0, foot_out, foot_ax)
        Nmax = fm["N_hoop"].max()
        t_new = Nmax / 2 / CF["tension_allow_pa"]
        if abs(t_new - t) < 1e-6:
            break
        t = t_new
    fl0 = fm
    E = CF["E_pa"]
    edge_strain = fl0["w"][0] / R
    print(f"\n3. Floor: hull + {H_F} m of water in tanks + outer tank wall, one sandwich {H_F} m deep")
    print(f"   outward load {fl0['q'] / 1e3:.1f} kPa (air {P_AIR / 1e3:.1f}, water {fl0['masses']['water'] * G_FLOOR / 1e3:.1f}, "
          f"rest {(fl0['q'] - P_AIR - fl0['masses']['water'] * G_FLOOR) / 1e3:.1f}); vault feet pull inward "
          f"{-foot_out / 1e6:+.2f} MN/m at each end, axially {foot_ax / 1e6:+.2f} MN/m")
    print(f"   skins sized for operation: {t * 100:.1f} cm each ({t * CF['rho']:.0f} kg/m2 each, before stiffeners); "
          f"edge moves {fl0['w'][0]:+.2f} m (hoop strain {edge_strain * 100:+.2f} %); decay length 1/beta {1 / fl0['beta']:.0f} m")
    # every vault case pulls on the floor's ends differently; the worst sizes the end ring
    eps_c = CF["compression_allow_pa"] / E
    floor_cases = {}
    ring_A = 0.0
    for name, vc in vault_cases.items():
        cs = vc["case"]
        args = dict(air=cs.get("air", True), spin=cs.get("spin", True))
        f0 = floor_model(t, 0.0, vc["foot_out_N_per_m"], vc["foot_axial_N_per_m"], **args)
        need = 0.0
        eps_t = CF["tension_allow_pa"] * (1.5 if vc["kind"] == "accident" else 1.0) / E
        over = lambda ff: ff["w"][0] / R < -eps_c * 1.001 or ff["w"][0] / R > eps_t * 1.001
        if over(f0):
            lo, hi = 0.0, 400.0
            for _ in range(60):
                mid = (lo + hi) / 2
                if over(floor_model(t, mid, vc["foot_out_N_per_m"], vc["foot_axial_N_per_m"], **args)): lo = mid
                else: hi = mid
            need = hi
        avoidable = (not cs.get("spin", True))       # pressurised before spin-up: avoided by spinning up first
        if not avoidable:
            ring_A = max(ring_A, need)
        floor_cases[name] = {"foot_out": vc["foot_out_N_per_m"], "N_end": f0["N_hoop"][0], "N_mid": f0["N_hoop"][len(f0["x"]) // 2],
                             "edge_stress": f0["N_hoop"][0] / (2 * t), "w_end": f0["w"][0], "ring_needed_m2": need}
        print(f"   {name:36s} feet pull inward {-vc['foot_out_N_per_m'] / 1e6:+6.2f} MN/m; hoop middle {f0['N_hoop'][len(f0['x']) // 2] / 1e6:6.1f}, "
              f"ends {f0['N_hoop'][0] / 1e6:7.1f} MN/m; skins at the ends {f0['N_hoop'][0] / (2 * t) / 1e6:6.0f} MPa"
              + (f" - over the allowable ({CF['compression_allow_pa'] / 1e6:.0f} compression, {eps_t * E / 1e6:.0f} tension): end ring {need:.1f} m2" if need else ""))
    ring_if_pressurised_first = floor_cases["construction: air, no spin"]["ring_needed_m2"]
    worst = max((k_ for k_ in floor_cases if vault_cases[k_]["case"].get("spin", True)), key=lambda k_: floor_cases[k_]["ring_needed_m2"])
    wc = vault_cases[worst]["case"]
    flr = floor_model(t, ring_A, vault_cases[worst]["foot_out_N_per_m"], vault_cases[worst]["foot_axial_N_per_m"],
                      air=wc.get("air", True), spin=wc.get("spin", True))
    ring_force = flr["ring_force"][0]
    ring_mass_t = ring_A * CF["rho"] * I["hull"]["stiffener_factor"] * CIRC / 1000
    # ring buckling in its plane, held by the shell as an elastic foundation:
    # N_cr = 2 sqrt(k_f EI) (long column on a foundation), k_f = shell stiffness over the decay length
    EI_r = E * ring_A * (H_F / 2)**2                 # two flanges, top and bottom of the 5 m tank depth
    k_f = flr["k"] / flr["beta"]
    N_cr = 2 * math.sqrt(k_f * EI_r) if ring_A else 0.0
    fl_op = floor_model(t, ring_A, foot_out, foot_ax)
    tau_allow = 100e6                                 # in-plane shear of a +-45 carbon web, design value
    def bend_shear(ff):
        Mx, Vx = np.abs(ff["M"]).max(), np.abs(ff["V"]).max()
        return Mx, Mx / H_F / t, Vx, Vx * I["hull"]["web_spacing_around_m"] / (H_F * MAT["floor_web_cfrp_m"])
    M_op, s_bend_op, V_op, tau_op = bend_shear(fl_op)
    M_floor, s_bend, V_floor, tau_web = bend_shear(flr)
    acc = vault_cases[worst]["kind"] == "accident"
    tw_x = np.maximum.reduce([np.full_like(fl_op["V"], MAT["floor_web_cfrp_m"]),
                              np.abs(fl_op["V"]) * I["hull"]["web_spacing_around_m"] / (H_F * tau_allow),
                              np.abs(flr["V"]) * I["hull"]["web_spacing_around_m"] / (H_F * tau_allow * (1.5 if acc else 1.0))])
    web_need_mm = 1000 * tw_x.max()
    web_area_floor = H_F / I["hull"]["web_spacing_around_m"] + H_F / I["hull"]["web_spacing_axial_m"]
    webs_floor_kg_m2 = float(np.mean(tw_x)) * CF["rho"] * H_F / I["hull"]["web_spacing_around_m"]         + MAT["floor_web_cfrp_m"] * CF["rho"] * H_F / I["hull"]["web_spacing_axial_m"]
    b_panel = I["hull"]["web_spacing_around_m"]
    s_cr_panel = 4 * math.pi**2 * E * t**2 / (12 * (1 - CF["nu"]**2) * b_panel**2)
    s_c_shell = min([0.0] + [fc["edge_stress"] for k_, fc in floor_cases.items() if vault_cases[k_]["case"].get("spin", True)])
    b_need = b_panel * math.sqrt(s_cr_panel / (-s_c_shell * I["safety"]["buckling_factor"])) if s_c_shell < 0 else b_panel
    print(f"   pressurising before spin-up would need end rings of {ring_if_pressurised_first:.1f} m2; spinning up first "
          f"(the floor tanks' water then holds the floor out) avoids that")
    if ring_A:
        print(f"   end ring for '{worst}': {ring_A:.1f} m2 of carbon, {abs(ring_force) / 1e6:,.0f} MN in "
              f"{'tension' if ring_force > 0 else 'compression'}, {ring_mass_t:,.0f} t per ring"
              + ("" if ring_force > 0 else f"; its in-plane buckling on the shell {N_cr / 1e6:,.0f} MN (margin "
                 f"{N_cr / abs(ring_force) / I['safety']['buckling_factor'] - 1:+.2f} with factor 1.5)"))
    else:
        print("   no end ring needed")
    print(f"   bending along the axis: operating {M_op / 1e6:.1f} MN m/m ({s_bend_op / 1e6:.0f} MPa in the skins), worst case "
          f"{M_floor / 1e6:.1f} ({s_bend / 1e6:.0f} MPa); shear in 5 mm webs every {b_panel:.0f} m: operating {tau_op / 1e6:.0f} MPa, "
          f"worst {tau_web / 1e6:.0f} MPa against {tau_allow / 1e6:.0f} ({tau_allow * 1.5 / 1e6:.0f} in an accident): webs up to "
          f"{web_need_mm:.0f} mm near the ends, {webs_floor_kg_m2:.1f} kg/m2 of floor on average")
    print(f"   skin panels between webs buckle at {s_cr_panel / 1e6:.1f} MPa; worst compression {-s_c_shell / 1e6:.0f} MPa: "
          + (f"stringers every {b_need:.1f} m or closer there (inside the x1.5 stiffener allowance)" if s_c_shell < -s_cr_panel else "ok"))
    OUT["floor"] = {"t_face_m": t, "q_pa": fl_op["q"], "foot_out": foot_out, "foot_axial": foot_ax, "cases": floor_cases, "worst_case": worst,
                    "N_mid": fl0["N_hoop"][len(fl0['x']) // 2], "N_end_no_ring": fl0["N_hoop"][0], "w_end_no_ring": fl0["w"][0],
                    "decay_m": 1 / fl0["beta"], "ring_area_m2": ring_A, "ring_force_N": ring_force, "ring_mass_t": ring_mass_t,
                    "ring_buckling_N": N_cr, "M_axial_max": M_floor, "bend_stress_pa": s_bend, "web_shear_pa": tau_web,
                    "panel_buckling_pa": s_cr_panel, "panel_compression_pa": -s_c_shell, "masses": flr["masses"],
                    "M_operating": M_op, "web_shear_operating_pa": tau_op, "web_needed_mm": web_need_mm, "stringer_spacing_m": b_need,
                    "webs_kg_m2": webs_floor_kg_m2, "ring_if_pressurised_first_m2": ring_if_pressurised_first}

    # --- masses
    vault_area = math.pi * A_V * 2 * math.pi * (R - (A_V + H_V / 2) * 2 / math.pi)   # arch length x circumference at its centroid
    floor_area = CIRC * LEN
    hull_now = D["hull"]["outer_kg_m2"] + D["hull"]["floor_deck_kg_m2"]
    vault_now = D["vault"]["glass_kg_m2"] + D["vault"]["frames_kg_m2"] + D["vault"]["cables_kg_m2"]
    berths = D["rim_berths"]["count"] * (D["rim_berths"]["cradle_t"] + D["rim_berths"]["tank_t"])
    city_t = D["city_load_kg_m2"] * floor_area / 1000
    vault_area_now = math.pi * A_V * 2 * math.pi * (R - A_V * 2 / math.pi)
    now = {"hull and deck": hull_now * floor_area / 1000, "vault glass, frames, cables": vault_now * vault_area_now / 1000,
           "end rings": 0.0, "floor tank walls and webs": 0.0, "vault cell walls": 0.0, "solar band": 0.0,
           "berths": berths, "water (shield)": 0.0, "city, soil, terrain": city_t}
    ms = flr["masses"]
    hull_new = (t * CF["rho"] * I["hull"]["stiffener_factor"] + I["hull"]["deck_kg_m2"]) * floor_area / 1000
    tank_wall = t * CF["rho"] * I["hull"]["stiffener_factor"] * floor_area / 1000 + webs_floor_kg_m2 * floor_area / 1000
    new = {"hull and deck": hull_new,
           "vault glass, frames, cables": (vm["glass_and_frames"] + rib_mass_kg_m2) * vault_area / 1000,
           "end rings": 2 * ring_mass_t, "floor tank walls and webs": tank_wall,
           "vault cell walls": vm["webs"] * vault_area / 1000,
           "solar band": I["solar"]["band_m"] * I["solar"]["kg_m2"] * CIRC / 1000, "berths": berths,
           "water (shield)": vm["water"] * vault_area / 1000 + ms["water"] * floor_area / 1000, "city, soil, terrain": city_t}
    print(f"\nMasses, two sections (t)            {'today':>12s} {'with 5 m water, as sized':>26s}")
    for k_ in now:
        print(f"   {k_:32s} {now[k_]:12,.0f} {new[k_]:26,.0f}")
    struct_keys = [k_ for k_ in now if k_ not in ("water (shield)", "city, soil, terrain")]
    s_now, s_new = sum(now[k_] for k_ in struct_keys), sum(new[k_] for k_ in struct_keys)
    print(f"   {'structure (no water, no city)':32s} {s_now:12,.0f} {s_new:26,.0f}")
    print(f"   {'all':32s} {sum(now.values()):12,.0f} {sum(new.values()):26,.0f}")
    M_tot = sum(new.values()) * 1000
    OUT["masses_t"] = {"today": now, "sized": new, "structure_today": s_now, "structure_sized": s_new}

    # --- 4. ring: catch, modes, imbalance
    cat = I["catch"]
    m_per_m = M_tot / CIRC
    EI_ring = E * t * H_F**2 / 2 * LEN
    EA_ring = E * 2 * t * LEN
    T_ring = fl0["N_hoop"][len(fl0['x']) // 2] * LEN
    P = cat["force_MN"] * 1e6
    rc = ring_catch(EI_ring, EA_ring, m_per_m, P)                       # finite elements, no tension stiffening
    w_chk, M_chk = ring_point_load(P, EI_ring, 0.0, 0.0)                 # the same by Fourier series: a check of both
    T_tot = float(np.trapezoid(fl_op["N_hoop"], fl_op["x"]))
    T_spin = m_per_m * W**2 * R**2
    T_press = T_tot - T_spin
    w_ring, M_ring = ring_point_load(P, EI_ring, T_press, m_per_m)
    modes = ring_modes(EI_ring, T_press, m_per_m)
    f2 = modes[0]["f_hz"]
    x = math.pi * cat["rise_s"] * f2
    daf = 1 + abs(math.sin(x)) / x
    s_ring = M_ring * daf / (H_F * t * LEN)
    e_cm = cat["ship_t"] * 1000 * R / M_tot
    # the Earth's tidal pull (gravity gradient) is a cos(2 theta) load that turns past the drum
    # at 2 (W - n_orbit): 3 n_orbit^2 r per unit mass
    n_orb = math.sqrt(3.986004418e14 / (6378137 + 700e3)**3)
    f_tide = 2 * (W - n_orb) / (2 * math.pi)
    q_tide = 3 * n_orb**2 * R * m_per_m / 2                              # amplitude of the cos 2 theta part, N/m
    w_tide_static = q_tide / ring_k(2, EI_ring, T_press, m_per_m)
    near = min(abs(f_tide - modes[0][k_]) for k_ in ("f_lo_hz", "f_hi_hz"))
    zeta = 0.02
    fn = min((modes[0][k_] for k_ in ("f_lo_hz", "f_hi_hz")), key=lambda v: abs(v - f_tide))
    r_ = f_tide / fn
    amp = 1 / math.sqrt((1 - r_**2)**2 + (2 * zeta * r_)**2)
    print(f"\n4. Ring in its own plane: a {cat['ship_t']} t Starship caught at a berth ({cat['force_MN']} MN)")
    print(f"   without the hoop tension: {rc['M_max'] / 1e6:,.0f} MN m (finite elements) / {M_chk / 1e6:,.0f} (series), "
          f"{rc['defl'] * 1000:,.0f} / {w_chk * 1000:,.0f} mm")
    print(f"   with the hoop tension ({T_tot / 1e9:.1f} GN round the drum) and spin: "
          f"{M_ring / 1e6:,.0f} MN m, x{daf:.2f} for the {cat['rise_s']} s grab = {s_ring / 1e6:.2f} MPa in the skins; "
          f"the rim moves {w_ring * daf * 1000:.0f} mm at the berth")
    print("   in-plane modes (turning frame, Coriolis split): " + ", ".join(
          f"n={md['n']} {md['f_lo_hz']:.4f}/{md['f_hi_hz']:.4f} Hz" for md in modes))
    print(f"   Earth's tidal pull turns past at {f_tide:.4f} Hz against the nearest n=2 wave {fn:.4f} Hz: "
          f"static {w_tide_static * 1000:.1f} mm, x{amp:.1f} with 2 % damping = {w_tide_static * amp * 1000:.0f} mm "
          f"({'NEAR RESONANCE' if abs(r_ - 1) < 0.15 else 'clear of resonance'})")
    # how much stiffer in bending the ring must be to move the n=2 waves 15 % away from the tide
    fac = 1.0
    while fac < 1e4:
        md = ring_modes(EI_ring * fac, T_press, m_per_m)[0]
        if min(abs(f_tide / md[k_] - 1) for k_ in ("f_lo_hz", "f_hi_hz")) > 0.15:
            break
        fac *= 1.1
    print(f"   to detune by 15 %: ring bending stiffness x{fac:.1f} (a deeper floor sandwich), or more damping (water baffles)")
    print(f"   centre of mass moves {e_cm * 100:.1f} cm with the ship on before the ballast is pumped "
          f"(today's lighter drum: about 40 cm)")
    OUT["ring"] = {"M_fem_no_tension": rc["M_max"], "M_series_no_tension": M_chk, "M": M_ring, "daf": daf, "stress_pa": s_ring,
                   "defl_m": w_ring * daf, "modes": modes, "tide_hz": f_tide, "tide_mm": w_tide_static * amp * 1000,
                   "com_shift_m": e_cm, "m_per_m": m_per_m, "T_total": T_tot, "detune_EI_factor": fac}

    # --- 5. spin-up, thermal
    Iz = sum(new[k_] * 1000 for k_ in new) * R**2      # nearly all the mass is near the rim
    Iz -= (new["vault glass, frames, cables"] + new["vault cell walls"]) * 1000 * (R**2 - (R - 2 * A_V / math.pi)**2)
    Iz -= vm["water"] * vault_area * (R**2 - (R - 2 * A_V / math.pi)**2)
    torque = Iz * W / I["spin_up_s"]
    shear_flow = torque / (2 * math.pi * R**2)
    th = I["thermal"]
    s_glass_frame = GL["E_pa"] * (GL["alpha_per_k"] - CB.get("alpha_per_k", 0.0)) * th["dT_glass_frame_k"] * th["frame_restraint"]
    s_floor_grad = E * CF["alpha_per_k"] * th["dT_through_floor_k"] / 2
    s_vault_grad = GL["E_pa"] * GL["alpha_per_k"] * th["dT_through_vault_k"] / 2 * th["frame_restraint"]
    print(f"\n5. Spin-up in {I['spin_up_s'] / 3600:.0f} h: moment of inertia {Iz:.3g} kg m2, torque {torque / 1e6:,.0f} MN m, "
          f"shear in the hull {shear_flow / (2 * t) / 1e6:.3f} MPa if it all went in at one end; energy {0.5 * Iz * W**2 / 3.6e12:,.0f} GWh")
    print(f"   thermal: glass against carbon frames over {th['dT_glass_frame_k']} K, {th['frame_restraint'] * 100:.0f} % restrained "
          f"{s_glass_frame / 1e6:.1f} MPa; {th['dT_through_floor_k']} K through the floor sandwich {s_floor_grad / 1e6:.1f} MPa; "
          f"{th['dT_through_vault_k']} K through the vault {s_vault_grad / 1e6:.1f} MPa")
    OUT["spin_up"] = {"Iz": Iz, "torque": torque, "shear_pa": shear_flow / (2 * t), "energy_J": 0.5 * Iz * W**2}
    OUT["thermal_pa"] = {"glass_frame": s_glass_frame, "floor_gradient": s_floor_grad, "vault_gradient": s_vault_grad}

    # --- 6. failure cases
    fails = {}
    # one cable broken: its two neighbours take half of its load each
    fails["one vault cable broken"] = {
        "neighbour cables": f"{1.5 * CB['working_pa'] / 1e9:.2f} GPa of {CB['ultimate_pa'] / 1e9:.1f} ultimate (margin {CB['ultimate_pa'] / (1.5 * CB['working_pa']) - 1:+.2f})",
        "panes on it": None}
    worst_net = max(max(c["inner_net_kpa"], c["outer_kpa"]) for c in cells) * 1e3
    s_cant = 3 * worst_net * VA["pane_short_m"]**2 / VA["glass_m"]**2      # a pane left on one cable: cantilever plate
    fails["one vault cable broken"]["panes on it"] = (f"a pane left hanging on one edge: {s_cant / 1e6:.0f} MPa against "
                                                     f"{GL['tension_allow_pa'] / 1e6:.0f} (FAILS unless the cell walls hold it)")
    # inner pane lost: the cell's water falls into the town; outer pane lost: the cell vents to space
    cell_vol = max(c["len_m"] for c in cells) * VA["pane_short_m"] * H_V
    s_inner_alone = 0.75 * P_AIR * VA["pane_short_m"]**2 / VA["glass_m"]**2
    fails["one inner pane lost"] = f"the cell's water, up to {cell_vol * RHO_W / 1000:.0f} t, falls into the town; air leaks into the cell"
    fails["one outer pane lost"] = (f"the cell's water boils and freezes into the vacuum until the hole ices over; the inner pane is left "
                                    f"holding the air alone: {s_inner_alone / 1e6:.0f} MPa of {GL['tension_allow_pa'] / 1e6:.0f} "
                                    f"({'ok' if s_inner_alone <= GL['tension_allow_pa'] else 'marginal'})")
    # hull panel joint failed: the outer tank wall takes the hoop force there, with a stress concentration at the opening
    scf = 2.5
    s_hole = fl0["N_hoop"][len(fl0['x']) // 2] / t
    fails["one hull panel joint failed"] = (f"the tank wall alone carries the hoop force there: {s_hole / 1e6:.0f} MPa, about "
                                           f"{s_hole * scf / 1e6:.0f} MPa at the corners (SCF {scf}) against {CF['tension_allow_pa'] / 1e6:.0f}: FAILS, "
                                           f"the joint needs to be stronger than the skin (crack-stopping straps)")
    dv = I["debris"]
    mass_d = math.pi / 6 * dv["d_m"]**3 * dv["rho_kg_m3"]
    energy = 0.5 * mass_d * dv["v_m_s"]**2
    # Cour-Palais crater depth in glass, cm: 0.64 d^1.06 rho^0.5 v^(2/3) (d cm, rho g/cm3, v km/s)
    crater = 0.64 * (dv["d_m"] * 100)**1.06 * (dv["rho_kg_m3"] / 1000)**0.5 * (dv["v_m_s"] / 1000)**(2 / 3)
    fails["1 cm debris hit"] = (f"{energy / 1e3:.0f} kJ; crater about {crater:.1f} cm deep in glass, so the 5 cm outer pane cracks "
                               f"through; the 5 m of water stops the fragments easily; the cell is lost as above. A thin bumper "
                               f"sheet about 1 m outside the vault would break the particle up first")
    for k_ in ("air lost while spinning", "half the vault water drained"):
        fails[k_] = (f"with cables: {vault_cases[k_]['verdict']}; with the compression ribs (sized for this case) the vault holds, "
                     f"and the floor's end rings take the vault feet")
    fails["one vault cable broken"] = (f"neighbours {fails['one vault cable broken']['neighbour cables']}; "
                                      f"{fails['one vault cable broken']['panes on it']}")
    print("\n6. Failure cases")
    for k_, v in fails.items():
        print(f"   {k_}: {v}")
    OUT["failures"] = fails
    (ROOT / "sim/results.json").write_text(json.dumps(OUT, indent=1, default=float), encoding="utf-8")
    print("\nwrote sim/results.json")


if __name__ == "__main__":
    main()
