"""The town of design 6: a valley town with terraced housing in a 100 m torus tube.

    python plan/make_city6.py      # writes station/city6.json and plan/city-plan6.html

Seeded, so it is the same every run. Separate from plan/make_city.py (designs 4 and 5),
which it does not touch.

Frame (all lengths in metres):
- x runs round the ring, measured along the valley floor's middle line (r = 300 m),
  0 to CIRC.
- z runs across the tube, 0 on the middle line, + toward the Sun's end (the glass side),
  - toward the anti-sunward wall where the terraces climb.
- h is height above the valley floor's lowest line, toward the axis.
The tube's wall, in (h, z): (50 - h)^2 + z^2 = 50^2.

Zones across the tube (degrees round the tube centre, 0 at the valley floor, + toward
the Sun): glass 30..180 (sunward side and crown), valley -30..30, terraces -115..-30,
farms -180..-115 (stacked farm decks under the crown).
"""
import html
import json
import math
import random
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SEED = 6006
R_C, A = 250.0, 50.0
R_F = R_C + A
CIRC = 2 * math.pi * R_F                     # 1,885 m round the valley's middle line
G0 = 0.75

# ---------------------------------------------------------------------------
# the cross-section
# ---------------------------------------------------------------------------
VALLEY_HALF = A * math.sin(math.radians(30))  # 25 m either side of the middle line
TOWER_MAX = 36.0                              # metres above the floor, at the middle line
GLASS_CLEAR = 15.0                            # least distance from any roof to the glass
STOREY = 3.2


def floor_h(z):
    """Height of the tube wall (the valley floor) at lateral position z."""
    return A - math.sqrt(max(0.0, A * A - z * z))


def wall_z(h, side=-1):
    """Lateral position of the tube wall at height h (side -1: anti-sunward)."""
    return side * math.sqrt(max(0.0, A * A - (A - h) ** 2))


def gravity(h):
    return G0 * (R_F - h) / R_F


def glass_ceiling(z):
    """Height of the glass above the floor's lowest line at lateral position z (+ side
    and the crown). The glass starts 30 degrees up the sunward side."""
    return A + math.sqrt(max(0.0, A * A - z * z))


def height_limit(z):
    """Tallest building at z: TOWER_MAX at the middle line, falling to two storeys at the
    valley's edges, and never within GLASS_CLEAR of the glass."""
    f = max(0.0, 1 - (abs(z) / VALLEY_HALF) ** 2)
    lim = 2 * STOREY + (TOWER_MAX - 2 * STOREY) * f
    return min(lim, glass_ceiling(z) - GLASS_CLEAR - floor_h(z))


# terraces: four levels of two storeys stepping up the anti-sunward wall; each level's
# roof in front of the level above is a 7 m garden terrace
TERR_LEVELS = []
LEVEL_H = [6.0, 14.0, 22.0, 30.0]
fronts = []
for k in reversed(range(len(LEVEL_H))):
    back = wall_z(LEVEL_H[k])
    f = back + 10.0
    if fronts:
        f = max(f, fronts[-1] + 7.0)
    fronts.append(f)
fronts = fronts[::-1]
for k, h0 in enumerate(LEVEL_H):
    back = wall_z(h0)
    TERR_LEVELS.append({"level": k, "h_floor": h0, "storeys": 2, "h_top": round(h0 + 2 * STOREY, 2),
                        "z_back": round(back, 2), "z_front": round(fronts[k], 2), "depth": round(fronts[k] - back, 2)})
for k, lv in enumerate(TERR_LEVELS):
    nxt = TERR_LEVELS[k + 1]["z_front"] if k + 1 < len(TERR_LEVELS) else lv["z_back"]
    lv["tread_m"] = round(max(0.0, lv["z_front"] - nxt), 2)          # garden terrace in front of the level above
    lv["gravity_g"] = round(gravity(lv["h_floor"]), 3)
TERR_TOP = TERR_LEVELS[-1]["h_top"]

# ---------------------------------------------------------------------------
# district kinds: what each holds, people per metre of ring, and loads
# ---------------------------------------------------------------------------
KINDS = {
    "forest":   {"label": "Forest", "len": (90, 140), "terraces": "orchard", "note": "dense woodland with winding paths and a brook"},
    "park":     {"label": "Park", "len": (80, 130), "terraces": "housing", "note": "open lawns, a pond, a play area, scattered trees"},
    "mall":     {"label": "Covered market hall", "len": (90, 140), "terraces": "housing", "note": "a two-storey shopping hall under a glass roof, food court"},
    "street":   {"label": "Shopping street", "len": (90, 130), "terraces": "housing", "note": "small shops and cafes on both sides of the promenade, tables outside"},
    "food":     {"label": "Food production", "len": (110, 160), "terraces": "greenhouse", "note": "greenhouses, a grown-meat plant, fish ponds; the stacked farms run all round under the crown"},
    "rows":     {"label": "Row houses", "len": (100, 150), "terraces": "housing", "note": "two-storey row houses with small gardens"},
    "courts":   {"label": "Courtyard blocks", "len": (100, 140), "terraces": "housing", "note": "three- and four-storey blocks round green courtyards"},
    "towers":   {"label": "Towers", "len": (90, 130), "terraces": "housing", "note": "residential towers up to 36 m on a plaza at the middle line"},
    "campus":   {"label": "School and clinic", "len": (80, 110), "terraces": "housing", "note": "a school with its yard and sports field, a clinic, a library"},
}
LIVING_M2 = 45.0                               # home floor per person (Swedish average about 42)
HOME_SHARE_TERRACE = 0.85                      # the rest of the terrace floor is shops, services, stairs


def plan():
    rnd = random.Random(SEED)
    order = ["towers", "street", "park", "rows", "forest", "mall", "courts", "food", "campus",
             "park", "street", "rows", "forest", "courts", "food", "towers"]
    # shuffle a little but never put the same kind side by side
    for _ in range(40):
        i, j = rnd.randrange(len(order)), rnd.randrange(len(order))
        o2 = order[:]; o2[i], o2[j] = o2[j], o2[i]
        if all(o2[k] != o2[(k + 1) % len(o2)] for k in range(len(o2))):
            order = o2
    lens = [rnd.uniform(*KINDS[k]["len"]) for k in order]
    sc = CIRC / sum(lens)
    lens = [l * sc for l in lens]
    districts, x = [], 0.0
    for i, (k, L) in enumerate(zip(order, lens)):
        districts.append({"id": i, "kind": k, "label": KINDS[k]["label"], "x0": round(x, 1), "x1": round(x + L, 1),
                          "terraces": KINDS[k]["terraces"], "note": KINDS[k]["note"]})
        x += L
    return districts


def build(districts):
    rnd = random.Random(SEED + 1)
    B, T, W, PATHS = [], [], [], []
    PROM = 4.0                                     # promenade half-width at the middle line

    def add_b(d, kind, x, z, w, dd, storeys=None, h=None, homes=0.0, roof="flat"):
        hl = height_limit(z)
        hh = h if h is not None else storeys * STOREY
        hh = min(hh, hl)
        st = max(1, int(round(hh / STOREY)))
        B.append({"d": d["id"], "kind": kind, "x": round(x % CIRC, 2), "z": round(z, 2), "w": round(w, 2), "dd": round(dd, 2),
                  "h": round(hh, 2), "storeys": st, "base": round(floor_h(z), 2), "roof": roof,
                  "homes_m2": round(homes * st * w * dd, 1)})

    def tree(x, z, r, s="round"):
        T.append({"x": round(x % CIRC, 2), "z": round(z, 2), "r": round(r, 2), "s": s, "base": round(floor_h(z), 2)})

    for d in districts:
        x0, x1, k = d["x0"], d["x1"], d["kind"]
        L = x1 - x0
        if k == "forest":
            n = int(L * 2 * VALLEY_HALF / 22)
            for _ in range(n):
                z = rnd.uniform(-VALLEY_HALF + 2, VALLEY_HALF - 2)
                if abs(z) < 1.5: continue
                tree(rnd.uniform(x0, x1), z, rnd.uniform(1.8, 3.6), rnd.choice(["round", "round", "conifer", "column"]))
            PATHS.append({"d": d["id"], "kind": "woodland path", "x0": x0, "x1": x1, "wiggle": 6.0})
            W.append({"d": d["id"], "kind": "brook", "x0": round(x0 + 5, 1), "x1": round(x1 - 5, 1), "z": round(rnd.uniform(8, 15), 1), "w": 2.0})
        elif k == "park":
            pw, pd = min(40.0, L * 0.35), 14.0
            W.append({"d": d["id"], "kind": "pond", "x": round(x0 + L * 0.55, 1), "z": 12.0, "w": round(pw, 1), "dd": pd})
            B.append({"d": d["id"], "kind": "play area", "x": round(x0 + L * 0.2, 1), "z": -14.0, "w": 18.0, "dd": 12.0, "h": 0.0,
                      "storeys": 0, "base": round(floor_h(-14), 2), "roof": "none", "homes_m2": 0.0})
            for _ in range(int(L / 9)):
                z = rnd.choice([-1, 1]) * rnd.uniform(6, VALLEY_HALF - 2)
                tree(rnd.uniform(x0, x1), z, rnd.uniform(2.0, 3.4))
            add_b(d, "cafe", x0 + L * 0.82, -10.0, 10, 8, storeys=1)
        elif k == "mall":
            add_b(d, "market hall", x0 + L / 2, -12.0, L * 0.75, 20.0, h=10.0, roof="glass")
            add_b(d, "market hall", x0 + L / 2, 13.0, L * 0.6, 18.0, h=8.0, roof="glass")
            for i in range(int(L / 25)):
                tree(x0 + 12 + i * 25, -1.5 + 3 * (i % 2) * 0 - 0.0, 1.6, "column")
        elif k == "street":
            for side in (-1, 1):
                xx = x0 + 3
                while xx < x1 - 8:
                    w = rnd.uniform(7, 12)
                    add_b(d, "shop and flats", xx + w / 2, side * (PROM + 6.5), w - 0.4, 12.0, storeys=rnd.choice([2, 3, 3]), homes=0.5)
                    xx += w
            for i in range(int(L / 14)):
                B.append({"d": d["id"], "kind": "cafe tables", "x": round(x0 + 7 + i * 14, 1), "z": rnd.choice([-1, 1]) * (PROM - 0.8),
                          "w": 4.0, "dd": 1.4, "h": 0.0, "storeys": 0, "base": 0.0, "roof": "none", "homes_m2": 0.0})
            for i in range(int(L / 18)):
                tree(x0 + 9 + i * 18, (1 if i % 2 else -1) * (PROM + 0.4), 1.5, "column")
        elif k == "food":
            add_b(d, "greenhouse", x0 + L * 0.3, -13.0, L * 0.5, 20.0, h=6.0, roof="glass")
            add_b(d, "grown-meat plant", x0 + L * 0.78, -12.0, L * 0.35, 22.0, h=12.0)
            add_b(d, "greenhouse", x0 + L * 0.5, 14.0, L * 0.7, 16.0, h=6.0, roof="glass")
            W.append({"d": d["id"], "kind": "fish ponds", "x": round(x0 + L * 0.5, 1), "z": 5.5, "w": round(L * 0.6, 1), "dd": 5.0})
        elif k == "rows":
            for side in (-1, 1):
                for zr in ((7.5, 8.0), (17.0, 7.0)):
                    xx = x0 + 4
                    while xx < x1 - 6:
                        w = rnd.uniform(6.0, 7.5)
                        add_b(d, "row house", xx + w / 2, side * zr[0], w - 0.2, zr[1], storeys=2, homes=0.9, roof=rnd.choice(["gable", "gable", "shed"]))
                        xx += w
                    xx += 4
            for i in range(int(L / 12)):
                tree(x0 + 6 + i * 12, rnd.choice([-1, 1]) * 12.3, rnd.uniform(1.4, 2.2))
        elif k == "courts":
            xx = x0 + 6
            while xx < x1 - 30:
                bw = rnd.uniform(30, 42)
                for side in (-1, 1):
                    zc = side * 14.0
                    st = rnd.choice([3, 4, 4])
                    add_b(d, "courtyard block", xx + bw / 2, zc - side * 6.5, bw, 6.0, storeys=st, homes=0.85)
                    add_b(d, "courtyard block", xx + bw / 2, zc + side * 6.5, bw, 6.0, storeys=st, homes=0.85)
                    add_b(d, "courtyard block", xx + 3, zc, 6.0, 7.0, storeys=st, homes=0.85)
                    add_b(d, "courtyard block", xx + bw - 3, zc, 6.0, 7.0, storeys=st, homes=0.85)
                    tree(xx + bw / 2, zc, 2.4)
                xx += bw + 8
        elif k == "towers":
            n = max(2, int(L / 32))
            for i in range(n):
                xx = x0 + L * (i + 0.5) / n
                z = (-1 if i % 2 else 1) * 9.0
                add_b(d, "tower", xx, z, 16.0, 16.0, h=TOWER_MAX, homes=0.8)
            for i in range(int(L / 10)):
                tree(x0 + 5 + i * 10, rnd.choice([-1, 1]) * rnd.uniform(18, 22), rnd.uniform(1.5, 2.5))
        elif k == "campus":
            add_b(d, "school", x0 + L * 0.3, -13.0, L * 0.4, 16.0, storeys=2)
            B.append({"d": d["id"], "kind": "sports field", "x": round(x0 + L * 0.3, 1), "z": 13.0, "w": round(L * 0.45, 1), "dd": 18.0,
                      "h": 0.0, "storeys": 0, "base": round(floor_h(13), 2), "roof": "none", "homes_m2": 0.0})
            add_b(d, "clinic", x0 + L * 0.75, -13.0, L * 0.3, 16.0, storeys=3)
            add_b(d, "library", x0 + L * 0.78, 13.0, 20.0, 14.0, storeys=2)
            for i in range(int(L / 10)):
                tree(x0 + 5 + i * 10, -4.8 if i % 2 else 4.8, 1.8)
    PATHS.append({"d": -1, "kind": "promenade", "x0": 0.0, "x1": round(CIRC, 1), "z": 0.0, "w": 2 * PROM})
    # The layout above is drawn on a symmetric 50 m valley; the terraces' lowest level stands
    # on its anti-sunward edge (front at TERR_LEVELS[0]["z_front"]), so squeeze it into the band
    # in front of them: z from that front + 1 m to the sunward edge.
    z_lo = TERR_LEVELS[0]["z_front"] + 1.0
    k = (VALLEY_HALF - z_lo) / (2 * VALLEY_HALF)
    zmap = lambda z: z_lo + (z + VALLEY_HALF) * k
    for b in B:
        b["z"] = round(zmap(b["z"]), 2); b["dd"] = round(b["dd"] * k, 2)
        if b["storeys"] > 0:
            hl = height_limit(b["z"])
            if b["h"] > hl:
                b["h"] = round(hl, 2); b["storeys"] = max(1, int(round(hl / STOREY)))
        b["base"] = round(floor_h(b["z"]), 2)
        if b["homes_m2"]:
            b["homes_m2"] = round(b["homes_m2"] * k, 1)
    for t in T:
        t["z"] = round(zmap(t["z"]), 2); t["base"] = round(floor_h(t["z"]), 2)
    for w in W:
        w["z"] = round(zmap(w["z"]), 2)
        for kk in ("dd",):
            if kk in w: w[kk] = round(w[kk] * k, 2)
        if "w" in w and "x" not in w: w["w"] = round(w["w"] * k, 2)
    for pth in PATHS:
        if "z" in pth:
            pth["z"] = round(zmap(pth["z"]), 2); pth["w"] = round(pth["w"] * k, 2)
    return B, T, W, PATHS


def terraces(districts):
    """Terraced levels up the anti-sunward wall, all round, by district."""
    out, people, floor_m2 = [], {}, {}
    for d in districts:
        for lv in TERR_LEVELS:
            r_mid = R_F - lv["h_floor"]
            len_here = (d["x1"] - d["x0"]) * r_mid / R_F        # shorter round the ring as it climbs toward the axis
            use = d["terraces"]
            fl = len_here * lv["depth"] * lv["storeys"]
            homes = fl * HOME_SHARE_TERRACE if use == "housing" else 0.0
            out.append({"d": d["id"], "level": lv["level"], "use": use, "x0": d["x0"], "x1": d["x1"], "floor_m2": round(fl, 1),
                        "homes_m2": round(homes, 1)})
    return out


def main():
    districts = plan()
    B, T, W, PATHS = build(districts)
    TER = terraces(districts)
    # people by district: valley homes plus the terraces above it
    for d in districts:
        hv = sum(b["homes_m2"] for b in B if b["d"] == d["id"])
        ht = sum(t["homes_m2"] for t in TER if t["d"] == d["id"])
        d["people_valley"] = int(hv / LIVING_M2)
        d["people_terraces"] = int(ht / LIVING_M2)
        d["people"] = d["people_valley"] + d["people_terraces"]
        d["length_m"] = round(d["x1"] - d["x0"], 1)
    pop = sum(d["people"] for d in districts)
    # land use of the valley floor (area at floor level), by district kind
    valley_area = CIRC * (VALLEY_HALF - TERR_LEVELS[0]["z_front"])
    by_kind = {}
    for d in districts:
        by_kind.setdefault(d["kind"], {"label": d["label"], "length_m": 0.0, "people": 0, "districts": 0})
        by_kind[d["kind"]]["length_m"] += d["length_m"]
        by_kind[d["kind"]]["people"] += d["people"]
        by_kind[d["kind"]]["districts"] += 1
    for v in by_kind.values():
        v["share_of_ring"] = round(v["length_m"] / CIRC, 3)
        v["length_m"] = round(v["length_m"], 1)
    # farms: stacked decks under the crown, all round, plus greenhouses in the food districts
    th0, th1 = math.radians(-180), math.radians(-115)
    farm_wall = sum(A * (th1 - th0) / 60 * 2 * math.pi * (R_C + A * math.cos(th0 + (th1 - th0) * (i + 0.5) / 60)) for i in range(60))
    FARM_DECKS = 6
    farm_floor = farm_wall * FARM_DECKS * 0.8                    # 80 % of each deck grows, the rest is aisles and plant
    greenhouse = sum(b["w"] * b["dd"] for b in B if b["kind"] == "greenhouse")
    orchard = sum(t["floor_m2"] / t_["storeys"] for t in TER for t_ in TERR_LEVELS[:1] if t["use"] in ("orchard", "greenhouse"))
    crop_need = 45.0 * 1.25                                     # m2 per person for all food, plus a quarter for grown meat's feed
    food_capacity = int((farm_floor + greenhouse + orchard) / crop_need)
    # loads per m2 of tube surface, for sim/design6.py
    terr_surface = sum(A * math.radians(85) / 40 * 2 * math.pi * (R_C + A * math.cos(math.radians(-30 - 85 * (i + 0.5) / 40))) for i in range(40))
    valley_surface = A * math.radians(60) * 2 * math.pi * (R_C + A * math.cos(math.radians(15)))
    bldg_kg_m2_floor = 200.0
    terr_floor = sum(t["floor_m2"] for t in TER)
    terr_load = (terr_floor * bldg_kg_m2_floor + terr_floor / 3 * 300.0) / terr_surface   # floors, plus the fill and structure carrying each level (300 per m2 footprint)
    valley_floor = sum(b["w"] * b["dd"] * max(1, b["storeys"]) for b in B if b["storeys"] > 0)
    valley_load = (valley_floor * bldg_kg_m2_floor + valley_area * 150.0 + sum(w.get("w", 0) * w.get("dd", w.get("w", 0)) for w in W) * 500.0) / valley_surface
    farm_load = FARM_DECKS * 110.0                              # deck 60 kg/m2, racks, water and growing medium 50
    people_m2 = {"homes_m2_per_person": LIVING_M2,
                 "valley_floor_m2_per_person": round(valley_area / max(1, pop), 1),
                 "all_floor_m2_per_person": round((valley_floor + terr_floor) / max(1, pop), 1)}
    green = sum(d["length_m"] for d in districts if d["kind"] in ("forest", "park")) * (VALLEY_HALF - TERR_LEVELS[0]["z_front"])
    green += sum(lv["tread_m"] * CIRC * (R_F - lv["h_top"]) / R_F for lv in TERR_LEVELS)           # garden terraces all round
    green += sum(d["length_m"] for d in districts if d["kind"] in ("rows", "courts", "towers", "campus")) * (VALLEY_HALF - TERR_LEVELS[0]["z_front"]) * 0.25   # gardens, courtyards, plazas
    city = {
        "name": "Design 6 town: valley and terraces",
        "note": "Generated by plan/make_city6.py (seeded). Coordinates: x round the ring along the valley's middle line (r = 300 m), "
                "z across the tube (+ toward the Sun's end, the glass side), h above the valley floor's lowest line. The wall: (50 - h)^2 + z^2 = 50^2.",
        "seed": SEED,
        "geometry": {"tube_centre_radius_m": R_C, "tube_radius_m": A, "floor_radius_m": R_F, "ring_length_m": round(CIRC, 2),
                     "valley_half_width_m": VALLEY_HALF, "zones_deg": {"glass": [30, 180], "valley": [-30, 30], "terraces": [-115, -30], "farms": [-180, -115]},
                     "storey_m": STOREY, "tower_max_m": TOWER_MAX, "glass_clearance_m": GLASS_CLEAR,
                     "gravity_g": {"floor": G0, "tower_top": round(gravity(TOWER_MAX), 3), "terrace_top": round(gravity(TERR_TOP), 3),
                                   "farms_crown": round(gravity(2 * A), 3)},
                     "height_limit_basis": "Tallest at the middle line, 36 m (11 storeys); two storeys at the valley's edges; never within 15 m of the glass. "
                                           "The limit is set by shade more than by room: the Sun shines across the tube from the glass side, so a tall tower "
                                           "shades the terraces behind it. Spin gravity falls with height: 0.75 g on the floor, 0.66 g on a tower's top floor."},
        "terrace_levels": TERR_LEVELS,
        "districts": districts,
        "kinds": {k: {"label": v["label"], "note": v["note"]} for k, v in KINDS.items()},
        "by_kind": by_kind,
        "buildings": B,
        "trees": T,
        "water": W,
        "paths": PATHS,
        "terraces": TER,
        "farms": {"decks": FARM_DECKS, "wall_m2": round(farm_wall), "grow_m2": round(farm_floor), "greenhouse_m2": round(greenhouse),
                  "orchard_and_terrace_greenhouse_m2": round(orchard), "crop_m2_per_person": crop_need, "feeds_people": food_capacity,
                  "basis": "Stacked farm decks hang under the crown all round (6 decks, 3 m apart, 0.5 to 0.6 g), lit by lamps powered by the solar collar; "
                           "greenhouses and terrace orchards use sunlight. 45 m2 of intensive crops per person for a full diet, plus a quarter for the feed "
                           "of grown meat (cell cultures fed on plant sugars)."},
        "population": {"total": pop, "valley": sum(d["people_valley"] for d in districts), "terraces": sum(d["people_terraces"] for d in districts),
                       **people_m2, "green_m2_per_person": round(green / max(1, pop), 1)},
        "loads_kg_m2": {"valley": round(valley_load, 1), "terraces": round(terr_load, 1), "farms": round(farm_load, 1)},
        "land_use_valley": {k: v["share_of_ring"] for k, v in by_kind.items()},
    }
    (ROOT / "station/city6.json").write_text(json.dumps(city, separators=(",", ":")), encoding="utf-8")
    write_plan(city)
    print(f"design 6 town: {len(districts)} districts, {len(B)} buildings, {len(T)} trees, {pop:,} people "
          f"(valley {city['population']['valley']:,}, terraces {city['population']['terraces']:,}); farms feed {food_capacity:,}")
    print("by kind: " + "; ".join(f"{v['label']} {v['share_of_ring'] * 100:.0f} % ({v['people']:,} people)" for v in by_kind.values()))
    print(f"loads kg/m2: {city['loads_kg_m2']}; {people_m2}; green {city['population']['green_m2_per_person']} m2 per person")


COL = {"forest": "#2f5a2a", "park": "#6b9a45", "mall": "#c9b98f", "street": "#d8a86a", "food": "#9bb34a", "rows": "#b9876a",
       "courts": "#a8756a", "towers": "#7d8ea3", "campus": "#d2c25a"}


def write_plan(city):
    """A plan page: the cross-section and the unrolled valley, district by district."""
    S = 0.55
    W_px = CIRC * S
    rows = []
    for d in city["districts"]:
        rows.append(f'<rect x="{d["x0"] * S:.1f}" y="0" width="{(d["x1"] - d["x0"]) * S:.1f}" height="{2 * VALLEY_HALF * S * 3:.1f}" fill="{COL[d["kind"]]}" opacity="0.35"/>'
                    f'<text x="{(d["x0"] + 2) * S:.1f}" y="-6" font-size="10">{html.escape(d["label"])} · {d["people"]}</text>')
    zs = lambda z: (VALLEY_HALF - z) * S * 3
    for b in city["buildings"]:
        if b["storeys"] == 0:
            continue
        rows.append(f'<rect x="{(b["x"] - b["w"] / 2) * S:.1f}" y="{zs(b["z"] + b["dd"] / 2):.1f}" width="{b["w"] * S:.1f}" height="{b["dd"] * S * 3:.1f}" '
                    f'fill="#555" opacity="{0.35 + 0.06 * min(10, b["storeys"]):.2f}"/>')
    for t in city["trees"][::2]:
        rows.append(f'<circle cx="{t["x"] * S:.1f}" cy="{zs(t["z"]):.1f}" r="{t["r"] * S * 1.5:.1f}" fill="#2e5d2a" opacity="0.7"/>')
    for w in city["water"]:
        if "x" in w:
            rows.append(f'<rect x="{(w["x"] - w["w"] / 2) * S:.1f}" y="{zs(w["z"] + w["dd"] / 2):.1f}" width="{w["w"] * S:.1f}" height="{w["dd"] * S * 3:.1f}" fill="#3a78a8"/>')
    # cross-section
    sec = []
    sx = lambda z: 160 + z * 2.6
    sy = lambda h: 300 - h * 2.6
    pts = " ".join(f"{sx(A * math.sin(t)):.1f},{sy(A - A * math.cos(t)):.1f}" for t in [i * 2 * math.pi / 120 for i in range(121)])
    sec.append(f'<polyline points="{pts}" fill="none" stroke="#888" stroke-width="2"/>')
    g0, g1 = math.radians(30), math.radians(180)
    gp = " ".join(f"{sx(A * math.sin(g0 + (g1 - g0) * i / 40)):.1f},{sy(A - A * math.cos(g0 + (g1 - g0) * i / 40)):.1f}" for i in range(41))
    sec.append(f'<polyline points="{gp}" fill="none" stroke="#4aa3d8" stroke-width="5" opacity="0.7"/>')
    for lv in city["terrace_levels"]:
        sec.append(f'<rect x="{sx(lv["z_back"]):.1f}" y="{sy(lv["h_top"]):.1f}" width="{(lv["z_front"] - lv["z_back"]) * 2.6:.1f}" height="{(lv["h_top"] - lv["h_floor"]) * 2.6:.1f}" fill="#b9876a"/>')
    for h in range(0, 36, 6):
        pass
    sec.append(f'<rect x="{sx(-8):.1f}" y="{sy(TOWER_MAX):.1f}" width="{16 * 2.6:.1f}" height="{TOWER_MAX * 2.6:.1f}" fill="#7d8ea3"/>')
    sec.append(f'<path d="M {sx(-48):.1f} {sy(80):.1f} L {sx(-20):.1f} {sy(95):.1f}" stroke="#9bb34a" stroke-width="12" opacity="0.8"/>')
    sec.append(f'<text x="{sx(15):.1f}" y="{sy(70):.1f}" font-size="12" fill="#4aa3d8">glass + 5 m water</text>'
               f'<text x="{sx(-50):.1f}" y="{sy(100):.1f}" font-size="12">stacked farms</text>'
               f'<text x="{sx(-49):.1f}" y="{sy(-8):.1f}" font-size="12">polyethylene shield</text>'
               f'<text x="{sx(30):.1f}" y="{sy(-12):.1f}" font-size="12">Sun comes from this end of the tube →</text>')
    p = city["population"]
    kinds = "".join(f'<tr><td><span style="display:inline-block;width:10px;height:10px;background:{COL[k]}"></span> {html.escape(v["label"])}</td>'
                    f'<td>{v["districts"]}</td><td>{v["share_of_ring"] * 100:.0f} %</td><td>{v["people"]:,}</td></tr>' for k, v in city["by_kind"].items())
    page = f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Design 6 town plan</title><style>
:root{{--bg:#fbfaf7;--fg:#222;--mut:#666}}
@media (prefers-color-scheme:dark){{:root{{--bg:#16181b;--fg:#e6e6e6;--mut:#9a9a9a}}}}
body{{background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif;margin:0;padding:16px;max-width:1100px}}
svg text{{fill:var(--fg)}} .scroll{{overflow-x:auto}} table{{border-collapse:collapse}} td,th{{padding:3px 10px;text-align:left;border-bottom:1px solid #8884}}
p.m{{color:var(--mut)}}</style></head><body>
<h1>Design 6: the valley town</h1>
<p>A torus 600 m across its outside, the living tube 100 m across, {RPM_TXT}. The town fills the bottom valley and climbs the
anti-sunward wall in four terraced levels of two storeys with garden terraces; stacked farms hang under the crown; the sunward side is glass with 5 m of water.
{p["total"]:,} people ({p["valley"]:,} in the valley, {p["terraces"]:,} on the terraces), {p["all_floor_m2_per_person"]} m² of building floor and
{p["green_m2_per_person"]} m² of forest and park per person. Farms feed {city["farms"]["feeds_people"]:,}.</p>
<h2>Cross-section</h2><svg viewBox="0 0 330 330" width="420">{''.join(sec)}</svg>
<h2>Districts</h2><table><tr><th>Kind</th><th>Districts</th><th>Share of the ring</th><th>People</th></tr>{kinds}</table>
<h2>The valley, unrolled ({CIRC:,.0f} m round)</h2><div class="scroll"><svg width="{W_px + 20:.0f}" height="{2 * VALLEY_HALF * S * 3 + 30:.0f}" viewBox="-5 -20 {W_px + 20:.0f} {2 * VALLEY_HALF * S * 3 + 30:.0f}">{''.join(rows)}</svg></div>
<p class="m">Top of the strip: the sunward edge of the valley (z = +25 m); bottom: the foot of the terraces (z = -25 m). Darker blocks are taller.
Generated by plan/make_city6.py, seed {SEED}.</p></body></html>"""
    (ROOT / "plan/city-plan6.html").write_text(page, encoding="utf-8")


RPM_TXT = f"turning {math.sqrt(G0 * 9.80665 / R_F) * 60 / (2 * math.pi):.2f} times a minute for 0.75 g on the valley floor"

if __name__ == "__main__":
    main()
