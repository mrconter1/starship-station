"""How the parts are joined in orbit, for every design: the method per connection, its mass, the robot time
to make it, the leak test and the repair. Concept-level, every number with its reason in JOINTS below.

    python sim/joints.py          # prints the per-design totals and writes station/joints.json
                                  # (design 6's totals in station/drum6.json are updated too)

Designs 4 and 5 take their joint masses from here inside sim/shield_power.py (drum_joints), so their mass,
launches, cost and build time include the joints; run shield_power.py after changing this file.

The rule behind the choices: no welding and no curing in orbit where a mechanical joint will do. Welding
in vacuum has flown only as experiments (electron-beam welding on Soyuz-6 in 1969 and the hand tool URI
on Salyut-7 in 1984); friction-stir welding needs tonnes of reaction force and a rigid backing; adhesive
bonding needs surface preparation, a controlled cure and gives no way to check the bond. So every joint is
something a robot can make, inspect and undo: capture latches, pins, bolts, clamp plates, gaskets.
"""
import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

RHO_CF = 1600.0          # carbon laminate, kg/m3 (sim/inputs.json)
RHO_TI = 4430.0          # Ti-6Al-4V, kg/m3
TAU_TI = 550e6           # Ti-6Al-4V shear strength used for pins and bolts, Pa
SIGMA_HOOP = 800e6       # hoop carbon allowable in the drums' sizing (shield_power: hoop carbon at 800 MPa)
SIGMA_T6 = 500e6         # design 6's carbon allowable (station/drum6.json hull)

# --- the catalogue --------------------------------------------------------------------------------------------
JOINTS = {
    "module_port": {
        "connection": "module to module and corner node (designs 1 to 3)",
        "method": "IDSS docking port, berthed by the tug's arm: soft capture ring, then 12 hard-capture hooks pull the "
                  "two seal faces together (two concentric elastomer seals), then a vestibule leak check by pressure decay",
        "why": "The module already carries two IDSS ports (1.2 t, in station.json's mass budget); IDSS is the international "
               "standard used by Crew Dragon and Starliner, androgynous, robot-friendly and undoable.",
        "mass": "already counted (the ports are in each module's budget)",
        "time_s": {"capture": 300, "hard_capture": 900, "leak_test": 7200},
        "repair": "Undock and re-mate; the seals are replaceable from inside the vestibule.",
        "sources": ["IDSS Interface Definition Document, rev. F (2022): https://www.internationaldockingstandard.com",
                    "NASA Docking System overview: https://www.nasa.gov/international-docking-system-standard/"],
    },
    "spoke_segment": {
        "connection": "spoke segments (rings) and the drum's hub and lift-shaft segments (design 4)",
        "method": "bolted flange ring with a double O-ring seal and a test port between the seals; 48 titanium bolts "
                  "driven by a ring of nut-runners on the tug's end effector, the way the ISS's CBM drives its 16 bolts",
        "why": "Short pressurised tubes: a flange is the lightest leak-tight joint for a closed tube and the CBM shows "
               "powered bolts work in orbit; the space between the two O-rings gives a quick leak check of the joint alone.",
        "mass_share_of_segment": 0.015,
        "time_s": {"capture": 300, "bolting": 900, "leak_test": 3600},
        "repair": "Unbolt, replace the O-rings, re-bolt.",
        "sources": ["Common Berthing Mechanism, NASA/TM-2005-213840 (Foster et al.), 16 powered bolts per CBM"],
    },
    "hull_axial": {
        "connection": "drum and torus hull panels, the seams that carry the hoop load (40 to 90 MN per metre in the drums)",
        "method": "pin-loaded loop joint, a hinge: each panel edge ends in carbon-fibre loops (knuckles 50 mm wide) "
                  "wrapped round a titanium bushing; the two edges interleave and a titanium pin is pushed through in "
                  "2 m lengths. The air side is sealed by a separate cover strip with two silicone gaskets, clamped "
                  "by captive screws; it carries no load",
        "why": "Bolted carbon joints reach only 40 to 60 % of the laminate's strength (Hart-Smith), so at 86 MN/m they "
               "would need ten rows of 36 mm bolts and double thickness over 0.8 m. Fibre wrapped round a pin keeps the "
               "load in the fibres (Empa's pin-loaded CFRP straps reach most of the strap's strength) and a robot "
               "only has to align the knuckles and push a pin; taking the pin out undoes it.",
        "loop_extra_m": 0.25,          # extra laminate per side where the fibres wrap the bushing, m
        "knuckle_m": 0.05,
        "seal_strip_kg_m": 2.0,        # 3 mm carbon cover 150 mm wide, two silicone gaskets, captive screws
        "rates": {"pin_m_per_min": 1.0, "seal_m_per_min": 2.0},
        "repair": "Pull the pin section, replace a cracked knuckle insert or the whole panel; gaskets are changed from inside.",
        "sources": ["Hart-Smith, Bolted joints in graphite-epoxy composites, NASA CR-144899 (1977)",
                    "Winistoerfer and Meier, pin-loaded CFRP straps (Empa), e.g. Composites Part A 31 (2000)",
                    "Lees, Winistoerfer, Meier: External prestressed CFRP straps, J. Composites for Construction (2002)"],
    },
    "hull_circ": {
        "connection": "drum and torus hull panels, the seams across the hoop (the lighter axial load)",
        "method": "bolted double-lap splice (two carbon splice plates, pad-up on both panels) with titanium bolts in "
                  "pre-drilled matched holes, a nut-runner crawler setting 6 bolts a minute; the same sealed cover strip",
        "why": "The load across these seams is about a quarter of the hoop load, low enough for bolts; matched holes "
               "drilled on the ground make it a placing-and-torquing job, as in automated aircraft assembly.",
        "axial_share": 0.25,
        "efficiency": 0.5,             # bolted composite joint efficiency (Hart-Smith: 0.4 to 0.6)
        "joint_width_m": 0.4,          # bolted zone per side
        "bolt_d_m": 0.020,
        "seal_strip_kg_m": 2.0,
        "rates": {"bolts_per_min": 6.0, "seal_m_per_min": 2.0},
        "repair": "Remove the cover strip and bolts, re-torque or replace the splice plate.",
        "sources": ["Hart-Smith, NASA CR-144899 (1977)", "MIL-HDBK-17-3F, chapter 7, bolted joints in composites"],
    },
    "hull_leak": {
        "connection": "every hull panel's seams",
        "method": "local pressure-decay test: a clamp-on hood over the fresh seam is pressurised to 1.5 times the cabin "
                  "pressure and watched for 30 minutes; then the whole drum or tube at a tenth of cabin pressure for 24 h "
                  "after spin-up, before the air goes in",
        "why": "Leaks are found seam by seam while the robot is still there, then once more as a whole at low pressure, "
               "which loads the structure only a tenth as much.",
        "time_s": {"panel": 1800, "whole": 86400},
        "sources": ["NASA-STD-7012, Leak test requirements (2019)"],
    },
    "edge_ring": {
        "connection": "floor edge rings (design 5)",
        "method": "segments joined by pin-loaded loop splices (several pins side by side), as the hull seams",
        "why": "Each ring carries hundreds of meganewtons; only fibre loops on pins reach that without a heavy bolted splice.",
        "loop_extra_m": 0.25,
        "segment_m": 16.0,
        "time_s": {"pinning": 3600},
        "repair": "Pull the pins, replace the segment.",
        "sources": ["as hull_axial"],
    },
    "vault_pane": {
        "connection": "glass panes on the cables (both skins of the vault, design 6's glass side)",
        "method": "structural glazing: the pane sits on the cable saddles on a silicone gasket and is held by aluminium "
                  "clamp plates screwed to the saddles (the frames already counted); a node clamp joins the cables where "
                  "panes meet",
        "why": "Clamp-plate glazing is how cable-net facades are built; silicone is used in space seals and keeps its "
               "grip from -60 to +200 C; a robot changes one pane by unscrewing four plates.",
        "gasket_kg_m": 1.0,
        "node_clamp_kg": 15.0,
        "time_s": {"clamping": 1200},
        "repair": "Unscrew the plates, lift the pane out, set a spare (the yearly spares are in the launch count).",
        "sources": ["Schlaich, Schober, Moschner: Prestressed cable-net facades, Structural Engineering International 15 (2005)",
                    "Dow Corning / NASA outgassing data for space-grade silicones (ASTM E595)"],
    },
    "vault_cable": {
        "connection": "the vault's main cables at their ends, and the hoop cables' closing splices",
        "method": "carbon-fibre strand cables ending in potted wedge sockets, pinned to the edge rings or the floor's "
                  "end; hoop cables arrive as rings on spools and are closed by one swaged coupler each",
        "why": "Potted wedge anchorages are the proven end of carbon cables (Empa, Storchenbruecke 1996); a pin is the "
               "simplest joint for a robot.",
        "socket_kg_per_MN": 36.0,      # spelter sockets: about 500 kg for a 14 MN rope
        "spacing_m": 2.5,
        "time_s": {"socket": 900},
        "repair": "A cable is replaced from spare length; the sockets are reused.",
        "sources": ["Meier, U.: Carbon fiber-reinforced polymers, modern materials in bridge engineering, SEI 2 (1992)",
                    "Bridon-Bekaert spelter socket data sheets (socket mass against rope strength)"],
    },
    "water_cell": {
        "connection": "the water between the glass skins and in the floor tanks",
        "method": "each cell holds a welded bladder made on the ground (clear ETFE film in the vault, polyethylene in the "
                  "floor), unfolded in place and filled through a quick-disconnect coupling; a gas pad at 10 kPa keeps the "
                  "water above its vapour pressure; humidity sensors between bladder and glass find a leak",
        "why": "A bladder makes the water-tightness a ground-made product, so no joint in orbit has to hold water; ETFE "
               "is clear (the Eden Project's cushions), and the bladder can be drained and replaced cell by cell.",
        "etfe_kg_m2": 1.2,             # 0.25 mm ETFE, both faces and the walls, per m2 of vault
        "pe_kg_m2": 2.0,               # 1 mm polyethylene, both faces, per m2 of floor
        "cell_m2": 40.0,
        "time_s": {"fit_and_fill_test": 2100},
        "repair": "Drain the cell, pull the bladder through a service hatch, fit a new one.",
        "sources": ["ISS Contingency Water Container (bladder bags), NASA JSC",
                    "ETFE cushion roofs: LeCuyer, ETFE: Technology and Design (2008)"],
    },
    "berth": {
        "connection": "catch berths, their trusses and the parking trusses",
        "method": "motorised capture latch and bolt per attachment, as the ISS truss's Segment-to-Segment Attach System; "
                  "four per truss attachment",
        "why": "SSAS joined the ISS truss segments robotically with a motorised bolt; a truss carries the catch loads (2 MN) "
               "with four such bolts.",
        "kg_each": 150.0,
        "per_berth": 4,
        "time_s": {"bolting": 3600},
        "repair": "Unbolt and swap the attachment.",
        "sources": ["ISS Integrated Truss: Segment-to-Segment Attach System (SSAS), NASA ISS assembly documentation"],
    },
    "solar": {
        "connection": "solar collar panels",
        "method": "orbital replacement units on latching mounts: a robot sets each panel and turns one latch",
        "why": "Panels age and get hit; ORU mounts let a robot swap them, as on the ISS.",
        "share_of_mass": 0.02,
        "panel_m2": 40.0,
        "time_s": {"latch": 600},
        "repair": "Unlatch and swap.",
        "sources": ["ISS ORU and its interfaces (SSP 30256 robotic compatibility)"],
    },
    "city": {
        "connection": "houses, halls, paving, terrain fill, walls (on the deck)",
        "method": "set on deck rails and pinned with spring clips; flat-packed houses bolted together inside, under air later",
        "why": "Under spin gravity they rest on the deck; the clips only keep them in place while the drum is unspun.",
        "share_of_mass": 0.005,
        "time_s": {"clips": 600},
        "repair": "Unclip.",
        "sources": [],
    },
    "polyethylene": {
        "connection": "design 6's polyethylene shield blocks",
        "method": "interlocking blocks in a strap net, tensioned once a ring of blocks is in",
        "why": "Bulk shielding needs to stay put, not to be sealed.",
        "share_of_mass": 0.003,
        "sources": [],
    },
}


def pin_kg_per_m(n_line):
    """Titanium pin mass per metre of seam for a seam load n_line (N/m), knuckles of 50 mm, double shear."""
    k = JOINTS["hull_axial"]["knuckle_m"]
    area = n_line * k / (2 * TAU_TI)
    return RHO_TI * area                      # a continuous pin: area times length


def axial_seam_kg_m(t, sigma):
    """Per metre of a hoop-carrying seam: fibre loops (both panels), pins, the seal strip. t = laminate (m)."""
    J = JOINTS["hull_axial"]
    n_line = t * sigma
    return 2 * J["loop_extra_m"] * t * RHO_CF + pin_kg_per_m(n_line) + J["seal_strip_kg_m"]


def circ_seam(t, sigma):
    """Per metre of a seam across the hoop: kg and bolts. Bolted double-lap with pad-ups."""
    J = JOINTS["hull_circ"]
    n_ax = J["axial_share"] * t * sigma
    t_ax = n_ax / sigma
    lam = 2 * J["joint_width_m"] * t_ax * (1 / J["efficiency"] - 1) + 2 * (2 * J["joint_width_m"]) * t_ax / (2 * J["efficiency"])
    bolt_cap = 2 * math.pi * (J["bolt_d_m"] / 2) ** 2 * TAU_TI
    bolts = n_ax / bolt_cap
    bolts_kg = bolts * RHO_TI * math.pi * (J["bolt_d_m"] / 2) ** 2 * (2.5 * t_ax / J["efficiency"] + 0.04) * 1.6  # shank through the stack, head and nut
    return {"kg_m": lam * RHO_CF + bolts_kg + J["seal_strip_kg_m"], "bolts_m": bolts}


def hull_panels(area_m2, t, sigma, w_around, l_along):
    """Seams of a hull of `area_m2` in panels w_around (hoop direction) by l_along."""
    n = area_m2 / (w_around * l_along)
    axial_len = n * l_along                   # seams between neighbours round the hoop run along the axis
    circ_len = n * w_around
    a = axial_seam_kg_m(t, sigma)
    c = circ_seam(t, sigma)
    J, C, L = JOINTS["hull_axial"], JOINTS["hull_circ"], JOINTS["hull_leak"]
    per_panel_s = (2 * l_along / J["rates"]["pin_m_per_min"] + l_along / J["rates"]["seal_m_per_min"]   # two skins, two pins
                   + 2 * w_around * c["bolts_m"] / C["rates"]["bolts_per_min"] + w_around / C["rates"]["seal_m_per_min"]) * 60 \
        + L["time_s"]["panel"]
    return {"panels": n, "axial_m": axial_len, "circ_m": circ_len, "axial_kg_m": a, "circ_kg_m": c["kg_m"],
            "bolts_per_m_circ": c["bolts_m"], "mass_t": (axial_len * a + circ_len * c["kg_m"]) / 1000,
            "join_s_per_panel": per_panel_s, "robot_h": n * per_panel_s / 3600,
            "line_load_MN_m": t * sigma / 1e6}


def vault_joints(area_m2, cable_force_N, cables, pane_m=(2.5, 16.0), skins=2):
    J, K, W = JOINTS["vault_pane"], JOINTS["vault_cable"], JOINTS["water_cell"]
    pane_a = pane_m[0] * pane_m[1]
    panes = skins * area_m2 / pane_a
    gasket_t = panes * 2 * (pane_m[0] + pane_m[1]) * J["gasket_kg_m"] / 1000
    clamps_t = panes * J["node_clamp_kg"] / 1000
    sockets = cables * 2 * skins
    sockets_t = sockets * K["socket_kg_per_MN"] * cable_force_N / 1e6 / 1000
    cells = area_m2 / W["cell_m2"]
    bladders_t = area_m2 * W["etfe_kg_m2"] / 1000
    robot_h = (panes * J["time_s"]["clamping"] + sockets * K["time_s"]["socket"] + cells * W["time_s"]["fit_and_fill_test"]) / 3600
    return {"panes": panes, "sockets": sockets, "cells": cells,
            "mass_t": gasket_t + clamps_t + sockets_t + bladders_t,
            "parts_t": {"gaskets": gasket_t, "node clamps": clamps_t, "cable sockets": sockets_t, "ETFE bladders": bladders_t},
            "join_s_per_pane": J["time_s"]["clamping"] + W["time_s"]["fit_and_fill_test"] / skins,
            "robot_h": robot_h}


def drum_joints(d, m, area_floor, area_vault, n_sections):
    """Designs 4 and 5 (called from sim/shield_power.py's drum_block). m: the sized masses_t (no joints yet)."""
    R = d["radius_m"]
    hull = m["hull carbon (both skins, x1.5)"]
    t = hull * 1000 / 1.5 / area_floor / RHO_CF          # laminate of both skins together, m
    h = hull_panels(area_floor, t, SIGMA_HOOP, d["panel_width_m"], d["panel_length_m"])
    # the vault's main cables: air pressure times the vault's radius, per cable 2.5 m apart
    p = d["atmosphere_kpa"] * 1000
    r_v = d["vault"].get("radius_m") or d["vault"]["rise_m"]
    if d["vault"].get("spans_drum"):
        r_v = n_sections * d["section_length_m"] / 2
    force = p * r_v * JOINTS["vault_cable"]["spacing_m"]
    arches = 1 if d["vault"].get("spans_drum") else n_sections
    cables = arches * 2 * math.pi * R / JOINTS["vault_cable"]["spacing_m"]
    v = vault_joints(area_vault, force, cables)
    floor_bladders_t = area_floor * JOINTS["water_cell"]["pe_kg_m2"] / 1000
    edge_t = m.get("edge rings (beam model)", 0.0)
    edge = {"joints": 0, "mass_t": 0.0}
    if edge_t > 0:
        ring_len = 2 * 2 * math.pi * R
        a_ring = edge_t * 1000 / RHO_CF / ring_len        # cross-section of one ring, m2
        nj = ring_len / JOINTS["edge_ring"]["segment_m"]
        per = 2 * JOINTS["edge_ring"]["loop_extra_m"] * a_ring * RHO_CF               # the fibre loops on both segments
        pins = a_ring * SIGMA_HOOP / (2 * TAU_TI) * 0.6 * RHO_TI                       # pins sized for double shear, 0.6 m long
        edge = {"joints": nj, "mass_t": nj * (per + pins) / 1000, "robot_h": nj * JOINTS["edge_ring"]["time_s"]["pinning"] / 3600}
    berths = d.get("rim_berths", {}).get("count", 0) + 10                                 # catch berths and the ten parking trusses
    berth_t = berths * JOINTS["berth"]["per_berth"] * JOINTS["berth"]["kg_each"] / 1000
    solar_t = m.get("solar collar (square, sunward end)", 0) * JOINTS["solar"]["share_of_mass"]
    hub = m.get("hub and spokes", 0) * JOINTS["spoke_segment"]["mass_share_of_segment"]
    total = h["mass_t"] + v["mass_t"] + floor_bladders_t + edge["mass_t"] + berth_t + solar_t + hub
    robot_h = h["robot_h"] + v["robot_h"] + edge.get("robot_h", 0) + berths * JOINTS["berth"]["time_s"]["bolting"] / 3600
    return {"mass_t": total, "robot_h": robot_h, "hull": h, "vault": v, "floor_bladders_t": floor_bladders_t, "edge": edge,
            "berths_t": berth_t, "solar_t": solar_t, "hub_spokes_t": hub, "cable_force_MN": force / 1e6, "laminate_mm": t * 1000,
            "share_of_structure": total / max(1.0, sum(m.values()))}


def torus_joints(D6):
    """Design 6: hull panels of the assumed 18 m ship's size, the glass side, PE straps, collar, berths."""
    M = D6["masses_t"]
    a, rc = D6["tube_radius_m"], D6["tube_centre_radius_m"]
    area = 4 * math.pi ** 2 * rc * a
    t = M["hull carbon (x1.5 stiffeners)"] * 1000 / 1.5 / area / RHO_CF
    panel = (15.0, 30.0)                     # assumed: the 18 m ship's bay taken as about 16 m by 40 m
    h = hull_panels(area, t, SIGMA_T6, *panel)
    glass = D6["sized"]["glass_m2"]
    gs = D6["glass_side"]
    force = gs["cables_cm2_per_m"]["meridional"] * 1e-4 * 1.5e9 * JOINTS["vault_cable"]["spacing_m"]   # at working stress
    cables = 2 * math.pi * rc / JOINTS["vault_cable"]["spacing_m"]
    v = vault_joints(glass, force, cables, tuple(gs["pane_m"]), gs["skins"])
    pe = M["polyethylene under the town"] * JOINTS["polyethylene"]["share_of_mass"]
    solar = M["solar collar"] * JOINTS["solar"]["share_of_mass"]
    berths = D6["rim_berths"]["count"] + 10
    berth_t = berths * JOINTS["berth"]["per_berth"] * JOINTS["berth"]["kg_each"] / 1000
    city = (M["town and farms: valley"] + M["town and farms: terraces"] + M["town and farms: farms"]) * JOINTS["city"]["share_of_mass"]
    total = h["mass_t"] + v["mass_t"] + pe + solar + berth_t + city
    robot_h = h["robot_h"] + v["robot_h"] + berths * JOINTS["berth"]["time_s"]["bolting"] / 3600
    return {"mass_t": total, "robot_h": robot_h, "hull": h, "vault": v, "pe_straps_t": pe, "solar_t": solar, "berths_t": berth_t,
            "city_clips_t": city, "cable_force_MN": force / 1e6, "laminate_mm": t * 1000, "panel_m": panel}


def apply_torus(D6, j):
    """Add the joints to design 6's masses, total, launches and costs (idempotent: replaces an earlier entry)."""
    M = D6["masses_t"]
    old = M.pop("joints and seals", 0)
    new = round(j["mass_t"])
    M["joints and seals"] = new
    D6["total_t"] = round(D6["total_t"] - old + new)
    pay18, payv3 = D6["launch_payload_t"], 40
    L18, LV3 = math.ceil(D6["total_t"] / pay18), math.ceil(D6["total_t"] / payv3)
    d18, dv3 = L18 - D6["launches"]["starship_18m"], LV3 - D6["launches"]["starship_v3"]
    D6["launches"] = {"starship_18m": L18, "starship_v3": LV3}
    L = json.loads((ROOT / "station/launch.json").read_text(encoding="utf-8"))
    C = json.loads((ROOT / "station/costs.json").read_text(encoding="utf-8"))
    for s, c in D6["costs_usd"].items():
        dhw = (new - old) * 1000 * D6["structure_usd_per_kg"][s]
        c["hardware"] = c["hardware"] + dhw
        c["total_18m"] = c["total_18m"] + dhw + d18 * L["vehicles"]["starship_18m"]["launch_usd"][s]
        c["total_v3"] = c["total_v3"] + dhw + dv3 * C["scenarios"][s]["launch_usd"]
    if "build_days" in D6:                     # ten a day less a fifth lost to weather, as sim/design6.py
        D6["build_days"] = {"starship_18m": round(L18 / (D6["launches_per_day"] * 0.8)), "starship_v3": round(LV3 / (D6["launches_per_day"] * 0.8))}
    D6["joints"] = {"note": "Joints and seals added 2026-12-13 by sim/joints.py: masses, robot hours, method per connection in station/joints.json.",
                    "mass_t": new, "robot_hours": round(j["robot_h"]), "hull_line_load_MN_m": round(j["hull"]["line_load_MN_m"], 2),
                    "hull_panels": round(j["hull"]["panels"]), "panes": round(j["vault"]["panes"]),
                    "join_s_per_hull_panel": round(j["hull"]["join_s_per_panel"]), "join_s_per_pane": round(j["vault"]["join_s_per_pane"])}


def rnd(v):
    if isinstance(v, dict):
        return {k: rnd(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [rnd(x) for x in v]
    if isinstance(v, float):
        return float(f"{v:.5g}")
    return v


def main():
    out = {"note": "Joining method per connection and per design (sim/joints.py). Concept-level; times are robot times in orbit.",
           "catalogue": JOINTS, "designs": {}}
    for key in ("drum", "drum5"):
        D = json.loads((ROOT / f"station/{key}.json").read_text(encoding="utf-8"))
        out["designs"][key] = {n: b.get("joints") for n, b in D["sized"]["by_sections"].items()}
        for n, b in D["sized"]["by_sections"].items():
            j = b.get("joints")
            if j:
                print(f"{key} x{n}: joints {j['mass_t']:,.0f} t ({100 * j['share_of_structure']:.1f} % of structure), "
                      f"hull {j['hull']['line_load_MN_m']:.0f} MN/m on {j['hull']['axial_m'] / 1000:,.0f} km of pinned seams "
                      f"({j['hull']['axial_kg_m']:.0f} kg/m) and {j['hull']['circ_m'] / 1000:,.0f} km of bolted ({j['hull']['circ_kg_m']:.0f} kg/m), "
                      f"{j['robot_h']:,.0f} robot hours, {j['hull']['join_s_per_panel'] / 3600:.1f} h per hull panel")
    F6 = ROOT / "station/drum6.json"
    D6 = json.loads(F6.read_text(encoding="utf-8"))
    D6["masses_t"].pop("joints and seals", None)
    j6 = torus_joints(D6)
    D6 = json.loads(F6.read_text(encoding="utf-8"))
    apply_torus(D6, j6)
    F6.write_text(json.dumps(D6, indent=2, ensure_ascii=False), encoding="utf-8")
    out["designs"]["drum6"] = rnd(j6)
    print(f"drum6: joints {j6['mass_t']:,.0f} t, hull {j6['hull']['line_load_MN_m']:.1f} MN/m, {j6['robot_h']:,.0f} robot hours, "
          f"{j6['hull']['join_s_per_panel'] / 3600:.1f} h per hull panel; total now {D6['total_t']:,} t, {D6['launches']['starship_18m']:,} launches")
    out["modules"] = {"note": "Designs 1 to 3: IDSS ports already in each module's 1.2 t of ports; no added mass. "
                              "Berthing holds the tug 20 min (capture and hard capture), then a 2 h vestibule leak check."}
    (ROOT / "station/joints.json").write_text(json.dumps(rnd(out), indent=1, ensure_ascii=False), encoding="utf-8")
    print("wrote station/joints.json and design 6's joints in station/drum6.json")


if __name__ == "__main__":
    main()
