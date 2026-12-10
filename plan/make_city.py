"""City plan for one 100 m section of the gravity drum, unrolled as a strip.

    python plan/make_city.py

writes station/city.json (the plan as data: zones, houses, trees, landings,
vault, and the area table measured from the geometry) and plan/city-plan.html
(the top-down plan page, self-contained). The strip wraps: x = 0 and
x = circumference are the same line on the drum.

Coordinates: x along the circumference (m, 0..C), z across the section
(m, 0 at end wall A, 100 at end wall B). Areas are measured by rasterising
the zones at 0.25 m, later zones drawn over earlier ones, so overlaps are
never counted twice.
"""
import json, math, random
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DR = json.loads((ROOT / 'station' / 'drum.json').read_text(encoding='utf-8'))

R = DR['radius_m']
W = DR['section_length_m']                      # 100 m across
C = 2 * math.pi * R                             # 1,407.4 m around
N_SPOKE = DR['spokes_per_section_end']                  # spokes at (j + 0.5) * 360/6 deg, 6 m in from each end wall
SPOKE_INSET = 6.0
LH = C / N_SPOKE                                # one neighbourhood per spoke pair: 234.6 m

# ---- section across the strip (z) ----
SERVICE = 4.0                                   # service lane along each end wall
PROM_Z0, PROM_Z1 = 42.0, 58.0                   # promenade: 4 m path, 8 m tree lawn, 4 m path
LAWN_Z0, LAWN_Z1 = 46.0, 54.0
NB = (SERVICE, PROM_Z0)                         # north band 38 m deep
SB = (PROM_Z1, W - SERVICE)                     # south band 38 m deep
AVE = 8.0                                       # spoke avenue width (x), crosses the whole width
LANE = 6.0                                      # green lane between neighbourhoods
PLAZA = (20.0, 14.0)                            # lift plaza at each spoke landing (x by z)

# ---- housing: single-storey row houses with a rear courtyard ----
LOT_W, LOT_D, BACK_LANE = 7.0, 17.0, 4.0        # 2 x 17 m lots + 4 m back lane = 38 m band
HOUSE_D = 13.0                                  # 7 x 13 m = 91 m2 floor, one storey; 4 m courtyard behind
PEOPLE_PER_HOME = 2.2
FOOD_M2_PER_PERSON = 44.0                       # NASA SP-413 intensive agriculture area per person

CENTRES = [
    ('Market hall and shops', 'centre'),
    ('School (ages 6-16)', 'centre'),
    ('Clinic and gym', 'centre'),
    ('Library and community hall', 'centre'),
    ('Preschool and playground hall', 'centre'),
    ('Workshops, offices and labs', 'centre'),
]
UTIL = ['Air revitalisation', 'Water recycling', 'Waste and recycling', 'Thermal and power plant room',
        'Stores and freight', 'Water recycling (2nd loop)']

TYPES = {
    'park':      {'label': 'Parks and lawns',                        'group': 'Green'},
    'lawn':      {'label': 'Promenade tree lawn (linear park)',       'group': 'Green'},
    'allot':     {'label': 'Allotments and food gardens',            'group': 'Food'},
    'housing':   {'label': 'Housing (row houses, courtyards, lanes)', 'group': 'Housing'},
    'centre':    {'label': 'Neighbourhood centres (shops, school, clinic, work)', 'group': 'Centres'},
    'utility':   {'label': 'Utilities (life support, water, recycling)', 'group': 'Utilities'},
    'path':      {'label': 'Walking and cycling paths',               'group': 'Movement'},
    'plaza':     {'label': 'Lift plazas at the spokes',               'group': 'Movement'},
    'service':   {'label': 'Service lanes along the end walls',       'group': 'Movement'},
}
ORDER = list(TYPES)

zones = []                                      # drawn in order; later wins


def Z(kind, x0, x1, z0, z1, name=None):
    zones.append({'type': kind, 'x0': round(x0, 2), 'x1': round(x1, 2), 'z0': z0, 'z1': z1, **({'name': name} if name else {})})


houses, trees, landings, labels = [], [], [], []
rnd = random.Random(7)

for n in range(N_SPOKE):
    o = n * LH                                  # neighbourhood starts at the green lane
    sx = o + LH / 2                             # spoke landing x
    a0, a1 = sx - AVE / 2, sx + AVE / 2         # spoke avenue
    w0, w1 = o + LANE / 2, o + LH - LANE / 2    # inside the green lanes
    # west half (between the lane and the avenue), east half (avenue to next lane)
    # north band: housing then utilities next to the lift plaza; east of the avenue a park
    Z('housing', w0, a0 - 42, *NB)
    Z('park', a0 - 42, a0 - 36, *NB, name='Green buffer')
    Z('utility', a0 - 36, a0, *NB, name=UTIL[n])
    Z('park', a1, w1, *NB, name=f'Park {n + 1}')
    # south band: housing, the neighbourhood centre by the avenue, then housing, a pocket park, allotments
    Z('housing', w0, a0 - 56, *SB)
    Z('park', a0 - 56, a0 - 46, *SB, name='Square')
    Z('centre', a0 - 46, a0, *SB, name=CENTRES[n][0])
    Z('housing', a1, a1 + 49, *SB)
    Z('park', a1 + 49, a1 + 71, *SB, name='Pocket park')
    Z('allot', a1 + 71, w1, *SB, name='Allotments')
    # movement
    Z('path', a0, a1, 0, W, name='Spoke avenue')
    Z('path', o - LANE / 2, o + LANE / 2, 0, W, name='Green lane')
    Z('plaza', sx - PLAZA[0] / 2, sx + PLAZA[0] / 2, 0, PLAZA[1], name='Lift plaza')
    Z('plaza', sx - PLAZA[0] / 2, sx + PLAZA[0] / 2, W - PLAZA[1], W, name='Lift plaza')
    landings += [{'x': round(sx, 2), 'z': SPOKE_INSET}, {'x': round(sx, 2), 'z': W - SPOKE_INSET}]
    labels.append({'x': round(a0 - 18, 1), 'z': (NB[0] + NB[1]) / 2, 'text': UTIL[n]})
    labels.append({'x': round(a0 - 23, 1), 'z': (SB[0] + SB[1]) / 2, 'text': CENTRES[n][0]})
    labels.append({'x': round((a1 + w1) / 2, 1), 'z': (NB[0] + NB[1]) / 2, 'text': f'Park {n + 1}'})

# promenade along the whole circumference, then the service lanes on top of everything at the walls
Z('path', 0, C, PROM_Z0, PROM_Z1, name='Promenade')
Z('lawn', 0, C, LAWN_Z0, LAWN_Z1, name='Promenade tree lawn')
for n in range(N_SPOKE):                        # the avenues and lanes cut through the lawn
    o, sx = n * LH, n * LH + LH / 2
    Z('path', sx - AVE / 2, sx + AVE / 2, LAWN_Z0, LAWN_Z1)
    Z('path', o - LANE / 2, o + LANE / 2, LAWN_Z0, LAWN_Z1)
Z('service', 0, C, 0, SERVICE, name='Service lane')
Z('service', 0, C, W - SERVICE, W, name='Service lane')
for n in range(N_SPOKE):                        # plazas open onto the service lane
    sx = n * LH + LH / 2
    Z('plaza', sx - PLAZA[0] / 2, sx + PLAZA[0] / 2, 0, PLAZA[1])
    Z('plaza', sx - PLAZA[0] / 2, sx + PLAZA[0] / 2, W - PLAZA[1], W)

# ---- houses inside each housing zone: two rows back to back, 4 m lane between ----
for zn in zones:
    if zn['type'] != 'housing':
        continue
    n_lots = int((zn['x1'] - zn['x0'] + 1e-6) // LOT_W)
    pad = (zn['x1'] - zn['x0'] - n_lots * LOT_W) / 2
    for k in range(n_lots):
        x = zn['x0'] + pad + k * LOT_W
        # front of each house faces the street side (the outer edge of the band), courtyard towards the back lane
        houses.append({'x': round(x + 0.3, 2), 'z': zn['z0'], 'w': LOT_W - 0.6, 'd': HOUSE_D})
        houses.append({'x': round(x + 0.3, 2), 'z': zn['z1'] - HOUSE_D, 'w': LOT_W - 0.6, 'd': HOUSE_D})

# ---- trees: rows on the promenade lawn and avenues, scattered in parks ----
for k in range(int(C // 8)):
    x = k * 8 + 4
    trees += [{'x': x, 'z': LAWN_Z0 + 2, 'r': 2.5}, {'x': x + 4, 'z': LAWN_Z1 - 2, 'r': 2.5}]
for zn in zones:
    if zn['type'] == 'park' and zn.get('name'):
        area = (zn['x1'] - zn['x0']) * (zn['z1'] - zn['z0'])
        for _ in range(int(area / 90)):         # about one tree per 90 m2, leaving open lawns
            trees.append({'x': round(rnd.uniform(zn['x0'] + 3, zn['x1'] - 3), 1),
                          'z': round(rnd.uniform(zn['z0'] + 3, zn['z1'] - 3), 1), 'r': round(rnd.uniform(2.2, 4.0), 1)})
    if zn['type'] == 'allot':
        for _ in range(4):
            trees.append({'x': round(rnd.uniform(zn['x0'] + 2, zn['x1'] - 2), 1),
                          'z': round(rnd.uniform(zn['z0'] + 2, zn['z1'] - 2), 1), 'r': 2.0})

# ---- measure areas by rasterising (0.25 m cells; the strip wraps at x = C) ----
CELL = 0.25
NX, NZ = int(round(C / CELL)), int(round(W / CELL))
grid = bytearray([ORDER.index('park')] * (NX * NZ))   # anything unassigned is open green
for zn in zones:
    t = ORDER.index(zn['type'])
    i0, i1 = round(zn['x0'] / CELL), round(zn['x1'] / CELL)
    j0, j1 = round(zn['z0'] / CELL), round(zn['z1'] / CELL)
    for j in range(max(0, j0), min(NZ, j1)):
        row = j * NX
        for i in range(i0, i1):
            grid[row + (i % NX)] = t
counts = [0] * len(ORDER)
for v in grid:
    counts[v] += 1
total = NX * NZ * CELL * CELL
areas = {k: counts[i] * CELL * CELL for i, k in enumerate(ORDER)}

homes = len(houses)
people = round(homes * PEOPLE_PER_HOME / 10) * 10
green = areas['park'] + areas['lawn']
floor_home = (LOT_W - 0.6) * HOUSE_D

# ---- the glass vault over the strip ----
SPAN, RISE = W, 30.0
VR = (SPAN / 2) ** 2 / (2 * RISE) + RISE / 2   # circle through both wall tops and the crown
seg = VR * VR * math.acos((VR - RISE) / VR) - (VR - RISE) * math.sqrt(2 * VR * RISE - RISE * RISE)
P = DR['atmosphere_kpa'] * 1000
air_rho = P * 0.0291 / (8.314 * 293)            # 34 % O2 / 66 % N2, molar mass about 29.1 g/mol, 20 C
vault_vol = seg * 2 * math.pi * (R - (RISE * 0.42))   # centroid of the arch section sits about 0.42 x rise above the floor
annulus_vol = math.pi * (R ** 2 - (R - 20) ** 2) * W      # the earlier 20 m high habitat, for comparison
h_at = lambda z: math.sqrt(VR ** 2 - (z - SPAN / 2) ** 2) - (VR - RISE)
vault = {
    'span_m': SPAN, 'rise_m': RISE, 'radius_m': round(VR, 1),
    'height_at_spoke_m': round(h_at(SPOKE_INSET), 1),
    'height_at_houses_edge_m': round(h_at(SERVICE), 1),
    'section_m2': round(seg), 'volume_m3': round(vault_vol, -3),
    'air_t': round(vault_vol * air_rho / 1000, -1),
    'annulus20_volume_m3': round(annulus_vol, -3), 'annulus20_air_t': round(annulus_vol * air_rho / 1000, -1),
    'tension_MN_per_m': round(P * VR / 1e6, 2), 'hull_tension_MN_per_m': round(P * R / 1e6, 2),
    'rib_spacing_m': 4.0, 'pane_m': [1.0, 2.0],
    'shield_target_t_m2': 4.5,
}

city = {
    'name': 'Drum section city plan',
    'note': 'One 100 m section of the gravity drum, unrolled. x runs around the circumference and wraps (x = 0 meets x = circumference); z runs across the section from end wall A (0) to end wall B (100). Single-storey buildings only, so daylight from the vault reaches every street and garden.',
    'strip': {'length_m': round(C, 1), 'width_m': W, 'area_m2': round(total), 'radius_m': R, 'gravity_g': 1.0, 'spin_rpm': DR['spin_rpm']},
    'layout': {'neighbourhoods': N_SPOKE, 'neighbourhood_length_m': round(LH, 1), 'service_lane_m': SERVICE,
               'promenade_m': PROM_Z1 - PROM_Z0, 'promenade_lawn_m': LAWN_Z1 - LAWN_Z0, 'spoke_avenue_m': AVE,
               'green_lane_m': LANE, 'cross_street_spacing_m': round(LH / 2, 1), 'lift_plaza_m': list(PLAZA),
               'spoke_inset_from_end_wall_m': SPOKE_INSET, 'band_depth_m': NB[1] - NB[0]},
    'housing': {'type': 'single-storey row houses, 7 m wide, with a 4 m rear courtyard', 'lot_m': [LOT_W, LOT_D],
                'floor_m2': round(floor_home), 'homes': homes, 'people_per_home': PEOPLE_PER_HOME, 'storeys': 1},
    'population': people,
    'per_person': {'total_m2': round(total / people), 'green_m2': round(green / people),
                   'home_floor_m2': round(floor_home / PEOPLE_PER_HOME)},
    'food': {'allotments_m2': round(areas['allot']), 'm2_per_person_for_full_diet': FOOD_M2_PER_PERSON,
             'share_grown_here': round(areas['allot'] / (people * FOOD_M2_PER_PERSON), 2),
             'note': 'The rest comes from a dedicated farm section (about one section in four), with layered growing under lamps where single-storey rules do not apply.'},
    'density_reference': {'source': 'NASA SP-413, Space Settlements: A Design Study (1977), Stanford torus: 10,000 people, about 67 m2 of projected area per person including agriculture, with multi-storey housing.',
                          'stanford_m2_per_person': 67},
    'types': TYPES,
    'areas_m2': {k: round(v) for k, v in areas.items()},
    'zones': zones, 'houses': houses, 'trees': trees, 'landings': landings, 'labels': labels,
    'vault': vault,
}
(ROOT / 'station' / 'city.json').write_text(json.dumps(city, indent=1), encoding='utf-8')

tpl = (ROOT / 'plan' / 'city-plan.template.html').read_text(encoding='utf-8')
(ROOT / 'plan' / 'city-plan.html').write_text(tpl.replace('/*CITY*/null', json.dumps(city, separators=(',', ':'))), encoding='utf-8')

print(f'strip {C:.1f} x {W} m = {total:,.0f} m2; homes {homes}, people {people}, trees {len(trees)}')
for k in ORDER:
    print(f'  {k:8s} {areas[k]:9,.0f} m2  {100 * areas[k] / total:5.1f} %')
print(f'vault r {VR:.1f} m, rise {RISE} m, tension {P * VR / 1e6:.2f} MN/m (hull {P * R / 1e6:.2f}); air {vault["air_t"]} t vs annulus {vault["annulus20_air_t"]} t')
