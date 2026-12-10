"""City plan for one 100 m section of the gravity drum, unrolled as a strip.

    python plan/make_city.py                      (design 4: station/drum.json)
    python plan/make_city.py --design 5           (design 5: station/drum5.json)

writes station/city.json (city5.json for design 5) (the plan as data: zones, houses, trees, landings,
vault, and the area table measured from the geometry) and plan/city-plan.html
(the top-down plan page, self-contained). The strip wraps: x = 0 and
x = circumference are the same line on the drum.

Coordinates: x along the circumference (m, 0..C), z across the section
(m, 0 at end wall A, 100 at end wall B). Areas are measured by rasterising
the zones at 0.25 m, later zones drawn over earlier ones, so overlaps are
never counted twice.
"""
import json, math, random, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SUFFIX = '5' if '--design' in sys.argv and sys.argv[sys.argv.index('--design') + 1] == '5' else ''
DR = json.loads((ROOT / 'station' / f'drum{SUFFIX}.json').read_text(encoding='utf-8'))

R = DR['radius_m']
W = DR['section_length_m']                      # 100 m across
C = 2 * math.pi * R                             # 1,407.4 m around
N_SPOKE = DR['spokes_per_section_end']                  # lift shafts per end wall, 6 m in from it
N_NB = DR.get('neighbourhoods', N_SPOKE)        # neighbourhoods round the strip (design 4: one per spoke pair)
SPOKE_EVERY = N_NB // N_SPOKE                   # a lift pair on every n-th neighbourhood
SPOKE_INSET = 6.0
LH = C / N_NB                                   # neighbourhood length: 234.6 m (design 4), 249.6 m (design 5)
GRAVITY_G = (DR['spin_rpm'] * 2 * math.pi / 60) ** 2 * R / 9.80665

# ---- section across the strip (z) ----
SERVICE = 4.0                                   # service lane along each end wall
PROM_Z0, PROM_Z1 = 42.0, 58.0                   # promenade: 4 m path, 8 m tree lawn, 4 m path
LAWN_Z0, LAWN_Z1 = 46.0, 54.0
NB = (SERVICE, PROM_Z0)                         # north band 38 m deep
SB = (PROM_Z1, W - SERVICE)                     # south band 38 m deep
AVE = 8.0                                       # spoke avenue width (x), crosses the whole width
LANE = 6.0                                      # green lane between neighbourhoods
PLAZA = (20.0, 14.0)                            # lift plaza at each spoke landing (x by z)
PARK_N = 44.0                                   # the park by each lift (north band); the rest of that band is housing

# ---- housing: single-storey row houses with a rear courtyard ----
LOT_W, LOT_D, BACK_LANE = 7.0, 17.0, 4.0        # 2 x 17 m lots + 4 m back lane = 38 m band
HOUSE_D = 13.0                                  # 7 x 13 m = 91 m2 floor, one storey; 4 m courtyard behind
LIVING_M2 = 42.0                                # living floor per person: Sweden about 42 m2, EU about 40 m2 (see BENCH)
# centre plot lengths along the street (38 m deep plots, 3 m set-back): sized from floor per person
# for about 700 people: school 10 m2 per pupil for ~12 %, preschool ~6 %, clinic and gym ~1 m2,
# library and hall ~0.8 m2; neighbourhood 1 holds the shopping street (20 m) and offices, neighbourhood 6 workshops and labs
CENTRE_W = [46, 30, 26, 22, 18, 40]
INSET = 3.0                                     # building set back inside its plot (halls); small shops 1.5 m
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
    'view':      {'label': 'Glass floor viewpoint (looking down at space)', 'group': 'Green'},
}
ORDER = list(TYPES)

zones = []                                      # drawn in order; later wins


def Z(kind, x0, x1, z0, z1, name=None, inset=None):
    zones.append({'type': kind, 'x0': round(x0, 2), 'x1': round(x1, 2), 'z0': z0, 'z1': z1, **({'name': name} if name else {}),
                  **({'inset': inset} if inset is not None else {})})


houses, trees, landings, labels = [], [], [], []
rnd = random.Random(7)

for n in range(N_NB):
    m = n % 6                                   # the six kinds of centre and plant room repeat round the strip
    lift = n % SPOKE_EVERY == 0
    o = n * LH                                  # neighbourhood starts at the green lane
    sx = o + LH / 2                             # spoke landing x
    a0, a1 = sx - AVE / 2, sx + AVE / 2         # spoke avenue
    w0, w1 = o + LANE / 2, o + LH - LANE / 2    # inside the green lanes
    # west half (between the lane and the avenue), east half (avenue to next lane)
    # north band: housing then utilities next to the lift plaza; east of the avenue a park
    Z('housing', w0, a0 - 42, *NB)
    Z('park', a0 - 42, a0 - 36, *NB, name='Green buffer')
    Z('utility', a0 - 36, a0, *NB, name=UTIL[m])
    Z('park', a1, a1 + PARK_N, *NB, name=f'Park {n + 1}')
    Z('housing', a1 + PARK_N, w1, *NB)
    # south band: housing, the neighbourhood centre by the avenue, then housing, a pocket park, allotments
    cw = CENTRE_W[m]                            # each centre sized to its job (see BENCH)
    Z('housing', w0, a0 - cw - 10, *SB)
    Z('park', a0 - cw - 10, a0 - cw, *SB, name='Square')
    Z('centre', a0 - cw - 10, a0 - cw, SB[0], SB[0] + 12, name='Corner shop and cafe', inset=1.5)   # on the square, by the promenade
    if m == 0:                                  # the town's shopping street, beside offices and workshops
        Z('centre', a0 - cw, a0 - cw + 20, *SB, name='Shopping street (small mall: groceries, pharmacy, shops)')
        Z('centre', a0 - cw + 20, a0, *SB, name='Offices and workshops')
    else:
        Z('centre', a0 - cw, a0, *SB, name=CENTRES[m][0])
    Z('housing', a1, a1 + 49, *SB)
    Z('park', a1 + 49, a1 + 71, *SB, name='Pocket park')
    Z('allot', a1 + 71, w1, *SB, name='Allotments')
    # movement
    Z('path', a0, a1, 0, W, name='Spoke avenue')
    Z('path', o - LANE / 2, o + LANE / 2, 0, W, name='Green lane')
    pl = 'Lift plaza' if lift else 'Avenue square'
    Z('plaza', sx - PLAZA[0] / 2, sx + PLAZA[0] / 2, 0, PLAZA[1], name=pl)
    Z('plaza', sx - PLAZA[0] / 2, sx + PLAZA[0] / 2, W - PLAZA[1], W, name=pl)
    if lift:
        landings += [{'x': round(sx, 2), 'z': SPOKE_INSET}, {'x': round(sx, 2), 'z': W - SPOKE_INSET}]
    labels.append({'x': round(a0 - 18, 1), 'z': (NB[0] + NB[1]) / 2, 'text': UTIL[m]})
    labels.append({'x': round(a0 - cw / 2, 1), 'z': (SB[0] + SB[1]) / 2, 'text': 'Shopping street, offices' if m == 0 else CENTRES[m][0]})
    labels.append({'x': round((a1 + w1) / 2, 1), 'z': (NB[0] + NB[1]) / 2, 'text': f'Park {n + 1}'})

# a glass floor viewpoint: one hull panel replaced by glass, in the park by the first lift
PW = C / round(C / DR['panel_width_m'])         # hull panels: 176 around, 6 across
PL = W / round(W / DR['panel_length_m'])
_pk = round((LH / 2 + AVE / 2 + PARK_N / 2) / PW)
VIEW = (_pk * PW - PW / 2, _pk * PW + PW / 2, PL, 2 * PL)
Z('view', VIEW[0], VIEW[1], VIEW[2], VIEW[3], name='Glass floor viewpoint')
labels.append({'x': round((VIEW[0] + VIEW[1]) / 2, 1), 'z': round(VIEW[3] + 3, 1), 'text': 'Glass floor'})

# promenade along the whole circumference, then the service lanes on top of everything at the walls
Z('path', 0, C, PROM_Z0, PROM_Z1, name='Promenade')
Z('lawn', 0, C, LAWN_Z0, LAWN_Z1, name='Promenade tree lawn')
for n in range(N_NB):                           # the avenues and lanes cut through the lawn
    o, sx = n * LH, n * LH + LH / 2
    Z('path', sx - AVE / 2, sx + AVE / 2, LAWN_Z0, LAWN_Z1)
    Z('path', o - LANE / 2, o + LANE / 2, LAWN_Z0, LAWN_Z1)
Z('service', 0, C, 0, SERVICE, name='Service lane')
Z('service', 0, C, W - SERVICE, W, name='Service lane')
for n in range(N_NB):                           # plazas open onto the service lane
    sx = n * LH + LH / 2
    Z('plaza', sx - PLAZA[0] / 2, sx + PLAZA[0] / 2, 0, PLAZA[1])
    Z('plaza', sx - PLAZA[0] / 2, sx + PLAZA[0] / 2, W - PLAZA[1], W)

# ---- houses inside each housing zone: two rows back to back, 4 m lane between ----
# Each street gets a style, so the town has character: terraces of narrow
# row houses, wider row houses, semi-detached pairs and detached houses with
# side gardens. One storey everywhere; fronts face the street (the outer edge
# of the band), courtyards and gardens face the back lane.
STYLES = [  # name, lot width (m), gap between houses (m), house depth (m)
    ('terrace', 6.0, 0.4, 12.5),
    ('row house', 7.0, 0.6, 13.0),
    ('semi-detached', 9.0, 2.5, 12.0),
    ('detached', 11.0, 3.5, 11.0),
]
for zi, zn in enumerate(zones):
    if zn['type'] != 'housing':
        continue
    for side in (0, 1):
        name, lot, gap, depth = STYLES[(zi * 2 + side) % len(STYLES)]
        span = zn['x1'] - zn['x0']
        n_lots = int((span + 1e-6) // lot)
        pad = (span - n_lots * lot) / 2
        for k in range(n_lots):
            x = zn['x0'] + pad + k * lot
            d = depth - (0.5 if (k * 7 + zi) % 3 == 0 else 0)          # a little variety along the street
            z = zn['z0'] if side == 0 else zn['z1'] - d
            houses.append({'x': round(x + gap / 2, 2), 'z': z, 'w': round(lot - gap, 2), 'd': d, 'style': name})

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

trees = [t for t in trees if not (VIEW[0] - 2 < t['x'] < VIEW[1] + 2 and VIEW[2] - 2 < t['z'] < VIEW[3] + 2)]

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
home_floor = sum(h['w'] * h['d'] for h in houses)
people = round(home_floor / LIVING_M2 / 10) * 10   # sized from living space per person, not people per home

# ---- space per person, against real towns ----
def hall_floor(pred):
    out = 0.0
    for zn in zones:
        if zn['type'] in ('centre', 'utility') and pred(zn):
            i = zn.get('inset', INSET)
            out += max(0, zn['x1'] - zn['x0'] - 2 * i) * max(0, zn['z1'] - zn['z0'] - 2 * i)
    return out
retail = hall_floor(lambda zn: zn.get('name', '').startswith(('Corner shop', 'Shopping street', 'Market')))
school = hall_floor(lambda zn: 'School' in zn.get('name', '') or 'Preschool' in zn.get('name', ''))
health = hall_floor(lambda zn: 'Clinic' in zn.get('name', ''))
civic = hall_floor(lambda zn: 'Library' in zn.get('name', ''))
work = hall_floor(lambda zn: 'Workshops' in zn.get('name', '') or 'Offices' in zn.get('name', ''))
util_floor = hall_floor(lambda zn: zn['type'] == 'utility')
streets = areas['path'] + areas['plaza'] + areas['service']
pp = lambda v: round(v / people, 1)
BENCH = [
    {'what': 'Living floor', 'here_m2_per_person': pp(home_floor), 'benchmark': 'Sweden about 42 m2, EU about 40 m2 per person',
     'source': 'Statistics Sweden (SCB), living space per person; Eurostat/EEA housing statistics'},
    {'what': 'Shops (retail floor)', 'here_m2_per_person': pp(retail), 'benchmark': 'Europe about 1.2-1.8 m2, US about 2-2.5 m2 per person',
     'source': 'European retail density reports (Cushman & Wakefield, JLL); ICSC/CoStar for the US (about 23 sq ft per person)'},
    {'what': 'Schools and preschool', 'here_m2_per_person': pp(school), 'benchmark': 'about 8-12 m2 per pupil, pupils about 12 % of people: 1-1.5 m2 per person',
     'source': 'typical European school building norms; Swedish age structure (ages 1-16)'},
    {'what': 'Clinic and gym', 'here_m2_per_person': pp(health), 'benchmark': 'primary care about 0.2-0.5 m2 per person (assumption, a health centre per 5,000-10,000 people)',
     'source': 'assumption'},
    {'what': 'Offices and workshops', 'here_m2_per_person': pp(work), 'benchmark': 'about 10-15 m2 per office worker; most work here is remote or in the utilities',
     'source': 'European office space benchmarks'},
    {'what': 'Library and community hall', 'here_m2_per_person': pp(civic), 'benchmark': 'about 0.5-1 m2 per person (assumption)', 'source': 'assumption'},
    {'what': 'Green space (parks, lawns, viewpoint)', 'here_m2_per_person': pp(areas['park'] + areas['lawn'] + areas['view']),
     'benchmark': 'WHO: at least 9 m2 per person, about 50 m2 as an ideal', 'source': 'WHO urban green space figures as widely cited'},
    {'what': 'Streets, paths and plazas (share of land)', 'here_share_pct': round(100 * streets / total, 1),
     'benchmark': 'walkable cities about 20-30 % of land; UN-Habitat recommends about 30 % for streets',
     'source': 'UN-Habitat (2014), A New Strategy of Sustainable Neighbourhood Planning: Five Principles'},
]
green = areas['park'] + areas['lawn'] + areas['view']
floor_home = sum(h['w'] * h['d'] for h in houses) / len(houses)

# ---- the glass vault over the strip ----
SPAN = float(DR['vault'].get('span_m', W))       # design 5: one vault over the whole drum (default sections)
RISE = SPAN / 2 if DR['vault'].get('shape') == 'semicircle' else float(DR['vault']['rise_m'])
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
    'cable_spacing_m': DR['vault']['cable_spacing_m'], 'pane_m': DR['vault']['pane_m'], 'glass_mm': DR['vault']['glass_mm'],
    'shield_target_t_m2': 4.5,
}

city = {
    'name': 'Drum section city plan',
    'note': 'One 100 m section of the gravity drum, unrolled. x runs around the circumference and wraps (x = 0 meets x = circumference); z runs across the section from end wall A (0) to end wall B (100). Single-storey buildings only, so daylight from the vault reaches every street and garden.',
    'strip': {'length_m': round(C, 1), 'width_m': W, 'area_m2': round(total), 'radius_m': R, 'gravity_g': round(GRAVITY_G, 2), 'spin_rpm': DR['spin_rpm']},
    'layout': {'neighbourhoods': N_NB, 'lift_every_neighbourhoods': SPOKE_EVERY, 'neighbourhood_length_m': round(LH, 1), 'service_lane_m': SERVICE,
               'promenade_m': PROM_Z1 - PROM_Z0, 'promenade_lawn_m': LAWN_Z1 - LAWN_Z0, 'spoke_avenue_m': AVE,
               'green_lane_m': LANE, 'cross_street_spacing_m': round(LH / 2, 1), 'lift_plaza_m': list(PLAZA),
               'spoke_inset_from_end_wall_m': SPOKE_INSET, 'band_depth_m': NB[1] - NB[0]},
    'housing': {'type': 'single-storey houses in four street styles: terraces (6 m lots), row houses (7 m), semi-detached (9 m) and detached (11 m), courtyards and gardens behind', 'styles': {st[0]: sum(1 for h in houses if h['style'] == st[0]) for st in STYLES}, 'lot_m': [LOT_W, LOT_D],
                'floor_m2': round(floor_home), 'homes': homes, 'people_per_home': round(people / homes, 2), 'storeys': 1,
                'wall_m': 3.6, 'room_height_m': 2.7, 'door_m': 2.1},
    'population': people,
    'per_person': {'total_m2': round(total / people), 'green_m2': round(green / people),
                   'home_floor_m2': round(home_floor / people)},
    'space_per_person': BENCH,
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
(ROOT / 'station' / f'city{SUFFIX}.json').write_text(json.dumps(city, indent=1), encoding='utf-8')

tpl = (ROOT / 'plan' / 'city-plan.template.html').read_text(encoding='utf-8')
(ROOT / 'plan' / f'city-plan{SUFFIX}.html').write_text(tpl.replace('/*CITY*/null', json.dumps(city, separators=(',', ':'))), encoding='utf-8')

print(f'strip {C:.1f} x {W} m = {total:,.0f} m2; homes {homes}, people {people}, trees {len(trees)}')
for k in ORDER:
    print(f'  {k:8s} {areas[k]:9,.0f} m2  {100 * areas[k] / total:5.1f} %')
print(f'vault r {VR:.1f} m, rise {RISE} m, tension {P * VR / 1e6:.2f} MN/m (hull {P * R / 1e6:.2f}); air {vault["air_t"]} t vs annulus {vault["annulus20_air_t"]} t')
