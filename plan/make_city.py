"""Procedural city plan for the gravity drums, one strip per 100 m section.

    python plan/make_city.py                      (design 4: station/drum.json)
    python plan/make_city.py --design 5           (design 5: station/drum5.json)

writes station/city.json (city5.json for design 5) and plan/city-plan.html
(city-plan5.html), the top-down plan page.

Everything is generated from fixed seeds, so it is the same on every run:
the terrain (gentle hills, never steeper than 1:28 on the streets), the
street layout (a promenade and local streets that meander, winding lanes and
park paths), each neighbourhood's arrangement of housing, parks, centres,
utilities and allotments, every house (footprint, L-shaped wings, roof type
and pitch, wall height, door and window layout, cladding and colours),
parks (shapes, paths, ponds, hills, tree clusters of three kinds and many
sizes), sunken plazas with stairs and accessible ramps, terraced allotments
with retaining walls. The land-use shares are steered toward real
space-per-person figures (see BENCH) and printed for checking.

Coordinates: x along the circumference (m, 0..C, wraps), z across the
section (0 at end wall A, 100 at end wall B). The land use is a list of
drawing operations (rectangles, paths as polylines with a width, ellipses),
drawn in order, later ones on top, rasterised at 0.5 m both here (areas)
and in the viewer (the same rules), so both agree.
"""
import json, math, random, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SUFFIX = '5' if '--design' in sys.argv and sys.argv[sys.argv.index('--design') + 1] == '5' else ''
DR = json.loads((ROOT / 'station' / f'drum{SUFFIX}.json').read_text(encoding='utf-8'))

R = DR['radius_m']
W = DR['section_length_m']                      # 100 m across
C = 2 * math.pi * R                             # around
N_SPOKE = DR['spokes_per_section_end']
N_NB = DR.get('neighbourhoods', N_SPOKE)
SPOKE_EVERY = N_NB // N_SPOKE
LH = C / N_NB                                   # neighbourhood length along the circumference
GRAVITY_G = (DR['spin_rpm'] * 2 * math.pi / 60) ** 2 * R / 9.80665
SECTIONS = max(DR['sections_options'])
RIM = DR.get('hub_link') == 'rim'               # design 5: no hub or spokes; ships dock on the outside of the rim
SEED = 4100 if SUFFIX else 1700
CELL = 0.5
SERVICE = 4.0
SPOKE_INSET = 6.0
LIVING_M2 = 42.0                                # living floor per person (Sweden ~42, EU ~40)
FOOD_M2_PER_PERSON = 44.0                       # NASA SP-413 intensive agriculture

TYPES = {
    'park':    {'label': 'Parks and lawns',                        'group': 'Green'},
    'lawn':    {'label': 'Promenade tree lawn (linear park)',       'group': 'Green'},
    'water':   {'label': 'Ponds',                                  'group': 'Green'},
    'allot':   {'label': 'Allotments and food gardens',            'group': 'Food'},
    'housing': {'label': 'Housing (houses, gardens, front yards)', 'group': 'Housing'},
    'centre':  {'label': 'Neighbourhood centres (shops, school, clinic, work)', 'group': 'Centres'},
    'utility': {'label': 'Utilities (life support, water, recycling)', 'group': 'Utilities'},
    'path':    {'label': 'Streets and paths',                      'group': 'Movement'},
    'plaza':   {'label': 'Plazas and squares',                     'group': 'Movement'},
    'service': {'label': 'Service lanes along the end walls',      'group': 'Movement'},
    'view':    {'label': 'Glass floor viewpoint (looking down at space)', 'group': 'Green'},
}
ORDER = list(TYPES)
CENTRES = ['Market hall and shops', 'School (ages 6-16)', 'Clinic and gym', 'Library and community hall',
           'Preschool and playground hall', 'Workshops, offices and labs']
CENTRE_W = [44, 30, 24, 22, 18, 38]             # plot length along the street, sized from floor per person (BENCH)
UTIL = ['Air revitalisation', 'Water recycling', 'Waste and recycling', 'Thermal and power plant room',
        'Stores and freight', 'Water recycling (2nd loop)']

# ---------------- terrain: gentle hills, the same rules as the viewer ----------------
# h(x, z) = sum a sin(2 pi k x / C + p) + sin(pi z / W) * sum b sin(2 pi m x / C + q) + off
# The z part is zero at the section edges, so neighbouring sections meet at the same height.
trng = random.Random(SEED)
kmax = max(2, int(C / 280))
KX = [[k, trng.uniform(0.6, 1.0), trng.uniform(0, 6.283)] for k in trng.sample(range(1, kmax + 1), 3)]
KZ = [[[k, trng.uniform(0.6, 1.0), trng.uniform(0, 6.283)] for k in trng.sample(range(1, kmax * 2 + 1), 2)] for _ in range(SECTIONS)]


def h_raw(x, z, sec):
    v = sum(a * math.sin(2 * math.pi * k * x / C + p) for k, a, p in KX)
    v += math.sin(math.pi * z / W) * sum(a * math.sin(2 * math.pi * k * x / C + p) for k, a, p in KZ[sec])
    return v


lo, hi, grade = 1e9, -1e9, 0.0
for sec in range(SECTIONS):
    for i in range(0, int(C), 4):
        for z in range(0, W + 1, 5):
            v = h_raw(i, z, sec)
            lo, hi = min(lo, v), max(hi, v)
            grade = max(grade, abs(h_raw(i + 1, z, sec) - v), abs(h_raw(i, min(W, z + 1), sec) - v) if z < W else 0)
S_T = min(3.2 / (hi - lo), 0.036 / grade)       # at most 3.2 m of relief, at most 1:28 anywhere
for t in KX:
    t[1] = round(t[1] * S_T, 4)
for s in KZ:
    for t in s:
        t[1] = round(t[1] * S_T, 4)
OFF = round(-lo * S_T + 0.05, 3)


def terrain(x, z, sec):
    return h_raw(x, z, sec) + OFF


# promenade centreline: meanders gently round the drum (integer periods, so it closes)
PROM = [[k, trng.uniform(1.0, 2.2), trng.uniform(0, 6.283)] for k in trng.sample(range(2, max(3, int(C / 200)) + 1), 2)]


def prom_z(x):
    return W / 2 + sum(a * math.sin(2 * math.pi * k * x / C + p) for k, a, p in PROM)


# ---------------- generation ----------------
def poly_along(x0, x1, fz, step=6.0):
    n = max(2, int(abs(x1 - x0) / step) + 1)
    return [[round(x0 + (x1 - x0) * i / (n - 1), 2), round(fz(x0 + (x1 - x0) * i / (n - 1)), 2)] for i in range(n)]


def wiggle(rng, amp, length):
    k, ph = rng.uniform(1.0, 2.2), rng.uniform(0, 6.283)
    return lambda u: amp * math.sin(2 * math.pi * k * u / length + ph)


def dist_seg(px, pz, ax, az, bx, bz):
    dx, dz = bx - ax, bz - az
    L2 = dx * dx + dz * dz or 1e-9
    t = max(0.0, min(1.0, ((px - ax) * dx + (pz - az) * dz) / L2))
    return math.hypot(px - ax - t * dx, pz - az - t * dz)


def near_path(paths, x, z, margin):
    for p in paths:
        pts, w = p['pts'], p['w'] / 2 + margin
        for (ax, az), (bx, bz) in zip(pts, pts[1:]):
            if min(ax, bx) - w <= x <= max(ax, bx) + w and dist_seg(x, z, ax, az, bx, bz) < w:
                return True
    return False


WALLS = {0: ['#f3efe6', '#efe2c8', '#e9d9c4', '#dfe4e6', '#f0dcd2', '#e4e8dc', '#f5ead8'],   # render
         1: ['#a77b52', '#8a6a4a', '#c19a6b', '#6f7f86', '#9b4f3f', '#d2c4a8', '#5d6b5a'],   # timber cladding
         2: ['#a0533c', '#b46a4b', '#8e4b3a', '#c08a6a', '#7a4636', '#b9a38a', '#9a5c45']}   # brick
ROOFC = ['#9c4f36', '#a85d3c', '#4b5058', '#3d4247', '#4f6a3a', '#7b3a2c', '#5d5f63', '#8a8f94', '#6b4a3a']
SPECIES = [('round', 0.55), ('conifer', 0.25), ('column', 0.2)]


def species(rng):
    u, acc = rng.random(), 0
    for name, p in SPECIES:
        acc += p
        if u < acc:
            return name
    return 'round'


def make_house(rng, cx, cz, rot, w, d, style):
    roof = rng.choices(['gable', 'hip', 'shed', 'flat'], [0.42, 0.24, 0.16, 0.18])[0]
    pitch = {'gable': rng.uniform(1.3, 2.7), 'hip': rng.uniform(1.0, 2.0), 'shed': rng.uniform(0.7, 1.4), 'flat': 0.35}[roof]
    mat = rng.choices([0, 1, 2], [0.5, 0.3, 0.2])[0]
    hse = {'x': round(cx, 2), 'z': round(cz, 2), 'rot': round(rot, 4), 'w': round(w, 2), 'd': round(d, 2),
           'h': round(rng.uniform(3.1, 3.8), 2), 'roof': roof, 'pitch': round(pitch, 2), 'ridge': rng.random() < 0.18,
           'lay': rng.randrange(4), 'back': rng.randrange(2), 'mat': mat, 'wall': rng.choice(WALLS[mat]),
           'roofc': rng.choice(ROOFC), 'style': style}
    if rng.random() < 0.32 and w > 6.5:          # an L: a wing to the garden at one end
        ww, wd = round(w * rng.uniform(0.35, 0.55), 2), round(rng.uniform(2.8, 4.5), 2)
        side = rng.choice([-1, 1])
        hse['wing'] = [round(side * (w - ww) / 2, 2), round(d / 2 + wd / 2, 2), ww, wd]
    return hse


def generate(sec):
    ops, houses, trees, landings, labels = [], [], [], [], []
    feat = {'levels': [], 'stairs': [], 'ramps': [], 'walls': [], 'mounds': []}
    paths = []                                    # for tree avoidance

    def R_(t, x0, x1, z0, z1, n=None, inset=None):
        op = {'k': 'r', 't': t, 'x0': round(x0, 2), 'x1': round(x1, 2), 'z0': round(z0, 2), 'z1': round(z1, 2)}
        if n: op['n'] = n
        if inset is not None: op['inset'] = inset
        ops.append(op)

    def P_(t, pts, w, n=None):
        op = {'k': 'p', 't': t, 'w': w, 'pts': pts}
        if n: op['n'] = n
        ops.append(op)
        paths.append(op)

    def E_(t, x, z, rx, rz, n=None):
        op = {'k': 'e', 't': t, 'x': round(x, 2), 'z': round(z, 2), 'rx': round(rx, 2), 'rz': round(rz, 2)}
        if n: op['n'] = n
        ops.append(op)

    lift_nbs = [] if RIM else [n for n in range(N_NB) if n % SPOKE_EVERY == 0]

    for n in range(N_NB):
        rng = random.Random(SEED * 1000 + sec * 97 + n)
        m = (n + sec * 2) % 6                     # the six kinds of centre and plant room, shifted per section
        o = n * LH
        lift = n in lift_nbs
        sx = o + LH / 2 + rng.uniform(-12, 12) * (not lift)
        lane = rng.uniform(5, 8)
        pz0 = lambda x: prom_z(x) - 8          # promenade edges
        pz1 = lambda x: prom_z(x) + 8
        # green lane between neighbourhoods, with a winding footpath
        R_('park', o - lane / 2, o + lane / 2, SERVICE, W - SERVICE, n='Green lane')
        f = wiggle(rng, lane / 2 - 1.5, W)
        P_('path', [[round(o + f(z), 2), z] for z in range(int(SERVICE), int(W - SERVICE) + 1, 6)], 2.0, 'Green lane path')
        # the two bands: north (service lane to promenade) and south (promenade to service lane)
        a0, a1 = o + lane / 2, o + LH - lane / 2
        av = 8.0 if lift else 3.5
        for band in ('N', 'S'):
            zin = (SERVICE, None) if band == 'N' else (None, W - SERVICE)
            west, east = (a0, sx - av / 2), (sx + av / 2, a1)
            if band == 'N':
                kinds = [('utility', 36), ('park', rng.uniform(28, 46)), ('housing', 0), ('housing', 0)]
            else:
                kinds = [('centre', CENTRE_W[m]), ('square', rng.uniform(9, 13)), ('park', rng.uniform(12, 22)),
                         ('allot', rng.uniform(32, 46)), ('housing', 0), ('housing', 0)]
            rng.shuffle(kinds)
            # split the kinds between the west and east halves, filling the rest with housing
            halves = {0: [], 1: []}
            for i, kd in enumerate(kinds):
                halves[i % 2].append(kd)
            for hi_, (xa, xb) in enumerate((west, east)):
                fixed = sum(wd for k, wd in halves[hi_] if k != 'housing')
                nh = sum(1 for k, _ in halves[hi_] if k == 'housing') or 1
                free = max(0.0, (xb - xa) - fixed)
                x = xa
                for k, wd in halves[hi_]:
                    wd = free / nh if k == 'housing' else wd
                    if wd < 1:
                        continue
                    bx0, bx1 = x, x + wd
                    zfun0 = (lambda xx: SERVICE) if band == 'N' else pz1
                    zfun1 = pz0 if band == 'N' else (lambda xx: W - SERVICE)
                    avg = lambda fz: sum(fz(bx0 + (bx1 - bx0) * i / 8) for i in range(9)) / 9    # the promenade covers any overlap
                    zb0 = avg(zfun0) if band == 'S' else SERVICE
                    zb1 = avg(zfun1) if band == 'N' else W - SERVICE
                    block(rng, k, bx0, bx1, zb0, zb1, band, n, m, sec, R_, P_, E_, houses, trees, feat, labels, paths, (zfun0, zfun1))
                    x = bx1
        # avenue or winding cross street through the middle of the neighbourhood
        if lift:
            R_('path', sx - av / 2, sx + av / 2, 0, W, n='Lift avenue')
        else:
            f = wiggle(rng, 4.0, W)
            P_('path', [[round(sx + f(z), 2), z] for z in range(0, W + 1, 5)], av, 'Cross street')
        # plazas at both ends of the avenue: sunken (stairs and an accessible ramp) or level squares
        for end in (0, 1):
            land = lift
            name = 'Lift plaza' if land else 'Square'
            z0, z1 = (0, 14) if end == 0 else (W - 14, W)
            R_('plaza', sx - 10, sx + 10, z0, z1, n=name)
            if land:
                landings.append({'x': round(sx, 2), 'z': SPOKE_INSET if end == 0 else W - SPOKE_INSET})
            if land or rng.random() < 0.5:
                sunken(rng, sx, end, feat)
        labels.append({'x': round(sx, 1), 'z': round(prom_z(sx), 1), 'text': f'Neighbourhood {n + 1}'})
    # the promenade, all the way round, then the service lanes and plaza mouths on top
    P_('path', poly_along(0, C, prom_z, 8), 16, 'Promenade')
    P_('lawn', poly_along(0, C, prom_z, 8), 8, 'Promenade tree lawn')
    R_('service', 0, C, 0, SERVICE, n='Service lane')
    R_('service', 0, C, W - SERVICE, W, n='Service lane')
    rng = random.Random(SEED * 31 + sec)
    x = 0.0
    while x < C:                                  # promenade trees, species changing along the way
        sp = species(rng)
        for side in (-2.5, 2.5):
            trees.append({'x': round(x, 1), 'z': round(prom_z(x) + side + rng.uniform(-0.5, 0.5), 1),
                          'r': round(rng.uniform(2.0, 3.0), 1), 's': sp})
        x += rng.uniform(7, 10)
    return ops, houses, trees, landings, labels, feat


def sunken(rng, sx, end, feat):
    """A plaza sunk 0.8 m: stairs down from the avenue, a 1:12 ramp along one side, retaining walls."""
    d = 0.8
    x0, x1 = sx - 10, sx + 10
    zo, zi = (SERVICE, 14.0) if end == 0 else (W - SERVICE, W - 14.0)    # outer (service lane) and inner (avenue) edges
    sgn = 1 if end == 0 else -1
    rs = rng.choice([0, 1])                       # ramp side
    rx0, rx1 = (x0, x0 + 1.5) if rs == 0 else (x1 - 1.5, x1)
    sx0, sx1 = (x0 + 1.5, x1) if rs == 0 else (x0, x1 - 1.5)
    run = 6 * 0.3                                 # six steps of 0.13 m rise, 0.3 m tread
    za, zb = sorted((zo, zi))
    feat['levels'].append({'x0': round(x0, 2), 'x1': round(x1, 2), 'z0': za, 'z1': zb, 'dh': -d})
    st_z0, st_z1 = sorted((zi, zi - sgn * run))
    feat['stairs'].append({'x0': round(sx0, 2), 'x1': round(sx1, 2), 'z0': round(st_z0, 2), 'z1': round(st_z1, 2),
                           'ax': 'z', 'top': 'z1' if end == 0 else 'z0', 'dh0': -d, 'dh1': 0.0, 'n': 6})
    rz0, rz1 = sorted((zi, zo + sgn * 0.4))
    feat['ramps'].append({'x0': round(rx0, 2), 'x1': round(rx1, 2), 'z0': round(rz0, 2), 'z1': round(rz1, 2),
                          'ax': 'z', 'top': 'z1' if end == 0 else 'z0', 'dh0': -d, 'dh1': 0.0})
    feat['walls'] += [
        {'x0': round(x0, 2), 'z0': zo, 'x1': round(x1, 2), 'z1': zo, 'lo': -d, 'hi': 0.0},          # against the service lane
        {'x0': round(x0, 2), 'z0': za, 'x1': round(x0, 2), 'z1': zb, 'lo': -d, 'hi': 0.0},
        {'x0': round(x1, 2), 'z0': za, 'x1': round(x1, 2), 'z1': zb, 'lo': -d, 'hi': 0.0},
        {'x0': round(rx1 if rs == 0 else rx0, 2), 'z0': rz0, 'x1': round(rx1 if rs == 0 else rx0, 2), 'z1': rz1, 'lo': -d, 'hi': 0.0, 'rail': True},
    ]


def block(rng, kind, x0, x1, z0, z1, band, n, m, sec, R_, P_, E_, houses, trees, feat, labels, paths, edges):
    if kind == 'utility':
        R_('utility', x0, x1, z0, z1, n=UTIL[m])
        return
    if kind == 'centre':
        name = CENTRES[m]
        if m == 0:
            sh = min(20, (x1 - x0) * 0.45)
            R_('centre', x0, x0 + sh, z0, z1, n='Shopping street (small mall: groceries, pharmacy, shops)')
            R_('centre', x0 + sh, x1, z0, z1, n='Offices and workshops')
        else:
            R_('centre', x0, x1, z0, z1, n=name)
        labels.append({'x': round((x0 + x1) / 2, 1), 'z': round((z0 + z1) / 2, 1), 'text': name})
        return
    if kind == 'square':
        R_('plaza', x0, x1, z0, z1, n='Square')
        R_('centre', x0, x1, z0, z0 + 11 if band == 'S' else z1 - 11, n='Corner shop and cafe', inset=1.5)
        return
    if kind == 'park':
        park(rng, x0, x1, z0, z1, n, R_, P_, E_, trees, feat, labels, paths)
        return
    if kind == 'allot':
        R_('allot', x0, x1, z0, z1, n='Allotments')
        k = max(2, int((x1 - x0) / rng.uniform(9, 13)))
        lv, levels = 0.0, []
        for i in range(k):
            levels.append(lv)
            lv = max(0.0, min(1.0, lv + rng.choice([-0.5, 0.5])))
        for i in range(k):
            a, b = x0 + (x1 - x0) * i / k, x0 + (x1 - x0) * (i + 1) / k
            if levels[i]:
                feat['levels'].append({'x0': round(a, 2), 'x1': round(b, 2), 'z0': round(z0, 2), 'z1': round(z1, 2), 'dh': levels[i]})
            if i:
                lo_, hi_ = sorted((levels[i - 1], levels[i]))
                if hi_ > lo_:
                    zm = (z0 + z1) / 2
                    feat['walls'].append({'x0': round(a, 2), 'z0': round(z0, 2), 'x1': round(a, 2), 'z1': round(zm - 0.6, 2), 'lo': lo_, 'hi': hi_})
                    feat['walls'].append({'x0': round(a, 2), 'z0': round(zm + 0.6, 2), 'x1': round(a, 2), 'z1': round(z1, 2), 'lo': lo_, 'hi': hi_})
                    up = 'x1' if levels[i] > levels[i - 1] else 'x0'
                    feat['stairs'].append({'x0': round(a - 0.6, 2), 'x1': round(a + 0.6, 2), 'z0': round(zm - 0.6, 2), 'z1': round(zm + 0.6, 2),
                                           'ax': 'x', 'top': up, 'dh0': lo_, 'dh1': hi_, 'n': 4})
        for _ in range(3):
            trees.append({'x': round(rng.uniform(x0 + 2, x1 - 2), 1), 'z': round(rng.uniform(z0 + 2, z1 - 2), 1),
                          'r': round(rng.uniform(1.6, 2.4), 1), 's': 'round'})
        return
    housing(rng, x0, x1, z0, z1, band, R_, P_, houses, trees, paths, edges)


def park(rng, x0, x1, z0, z1, n, R_, P_, E_, trees, feat, labels, paths):
    name = f'Park {n + 1}' if (x1 - x0) > 28 else 'Pocket park'
    R_('park', x0, x1, z0, z1, n=name)
    labels.append({'x': round((x0 + x1) / 2, 1), 'z': round((z0 + z1) / 2, 1), 'text': name})
    area = (x1 - x0) * (z1 - z0)
    own = []
    # one or two winding paths across the park
    for _ in range(1 if area < 900 else 2):
        za, zb = rng.uniform(z0 + 3, z1 - 3), rng.uniform(z0 + 3, z1 - 3)
        f = wiggle(rng, min(5.0, (z1 - z0) / 5), x1 - x0)
        pts = [[round(x0 + (x1 - x0) * i / 8, 2), round(za + (zb - za) * i / 8 + f((x1 - x0) * i / 8), 2)] for i in range(9)]
        P_('path', pts, 2.5, f'{name} path')
        own.append(paths[-1])
    pond = None
    if area > 1300 and rng.random() < 0.55:
        rx, rz = rng.uniform(5, min(13, (x1 - x0) / 4)), rng.uniform(3.5, min(8, (z1 - z0) / 4))
        for _ in range(20):
            px, pz = rng.uniform(x0 + rx + 3, x1 - rx - 3), rng.uniform(z0 + rz + 3, z1 - rz - 3)
            if not near_path(own, px, pz, max(rx, rz) + 1):
                pond = (px, pz, rx, rz)
                E_('water', px, pz, rx, rz, n=f'{name} pond')
                break
    for _ in range(rng.randint(0, 2 if area > 900 else 1)):            # gentle hills
        r = rng.uniform(7, min(15, (x1 - x0) / 3, (z1 - z0) / 2))
        if r < 5:
            continue
        mx, mz = rng.uniform(x0 + r, x1 - r), rng.uniform(z0 + r, z1 - r)
        if near_path(own, mx, mz, r * 0.7) or (pond and math.hypot((mx - pond[0]) / (r + pond[2]), (mz - pond[1]) / (r + pond[3])) < 1):
            continue
        feat['mounds'].append({'x': round(mx, 2), 'z': round(mz, 2), 'r': round(r, 2), 'h': round(rng.uniform(0.15, 0.24) * r, 2)})
    # trees in clusters, keeping off paths and water, open lawns between
    for _ in range(max(1, int(area / 420))):
        cx, cz = rng.uniform(x0 + 3, x1 - 3), rng.uniform(z0 + 3, z1 - 3)
        sp = species(rng)
        for _ in range(rng.randint(2, 7)):
            tx, tz = cx + rng.gauss(0, 4), cz + rng.gauss(0, 3)
            if not (x0 + 1.5 < tx < x1 - 1.5 and z0 + 1.5 < tz < z1 - 1.5) or near_path(own, tx, tz, 1.2):
                continue
            if pond and ((tx - pond[0]) / (pond[2] + 1.5)) ** 2 + ((tz - pond[1]) / (pond[3] + 1.5)) ** 2 < 1:
                continue
            trees.append({'x': round(tx, 1), 'z': round(tz, 1), 'r': round(rng.uniform(1.8, 4.2), 1), 's': sp})


STYLES = [  # name, lot width (m), gap between houses (m), house depth (m)
    ('terrace', 6.4, 0.3, 11.5), ('row house', 7.5, 0.6, 11.0), ('semi-detached', 9.5, 2.0, 10.5), ('detached', 12.0, 3.5, 10.0)]


def housing(rng, x0, x1, z0, z1, band, R_, P_, houses, trees, paths, edges):
    """Two kinds of block: houses back to back fronting the promenade and the
    service lane (gardens meeting at a garden lane), or two rows along a
    meandering street of their own."""
    R_('housing', x0, x1, z0, z1)
    b2b = rng.random() < 0.7
    mid = (z0 + z1) / 2
    amp, kk, ph = rng.uniform(1.0, 2.2), rng.uniform(0.5, 1.0), rng.uniform(0, 6.283)    # one or two gentle bends (at most about 7 degrees)
    f = lambda u: amp * math.sin(2 * math.pi * kk * u / max(40, x1 - x0) + ph)
    sz = (lambda x: mid) if b2b else (lambda x: mid + f(x - x0))
    if not b2b:
        P_('path', poly_along(x0, x1, sz, 5), 4.5, 'Street')
    x = x0 + rng.uniform(40, 70)                  # footpaths across the block
    while x < x1 - 30:
        g = wiggle(rng, 1.5, z1 - z0)
        P_('path', [[round(x + g(z - z0), 2), round(z, 2)] for z in [z0 + (z1 - z0) * i / 6 for i in range(7)]], 2.0, 'Footpath')
        x += rng.uniform(100, 160)
    foot = [p for p in paths[-8:] if p.get('n') == 'Footpath']
    for side in (-1, 1):                          # -1: the row nearer z0, +1: nearer z1
        name, lot, gap, depth = rng.choice(STYLES)
        x = x0 + rng.uniform(0.5, 2.5)
        k = 0
        while True:
            lw = lot + rng.uniform(-0.6, 0.6)
            if x + lw > x1 - 0.5:
                break
            cx = x + lw / 2
            if any(min(abs(cx - q[0]) for q in fp['pts']) < lw / 2 + 2 for fp in foot):
                x += 3.0; continue
            setback = rng.uniform(1.2, 2.8)
            e0, e1 = max(z0, edges[0](cx)), min(z1, edges[1](cx))   # the real edges here (the promenade meanders)
            if b2b:                               # front to the outer street, garden toward the 3 m garden lane
                room = (e1 - e0) / 2 - 1.5
                d = min(depth + rng.uniform(-1.0, 1.5), room - setback - 2.5)
                cz = (e0 + setback + d / 2) if side < 0 else (e1 - setback - d / 2)
                rot = 0.0 if side < 0 else math.pi
                garden = room - setback - d
                tz = cz - side * (d / 2 + garden / 2)
            else:                                 # front to the street in the middle
                zs = sz(cx)
                ang = math.atan2(sz(cx + 1) - sz(cx - 1), 2)
                room = (zs - e0) if side < 0 else (e1 - zs)
                d = min(depth + rng.uniform(-1.0, 1.5), room - 2.25 - setback - 2.5)
                cz = zs + side * (2.25 + setback + d / 2)
                rot = -ang + (math.pi if side < 0 else 0)      # local +z (the garden side) points away from the street
                garden = room - 2.25 - setback - d
                tz = cz + side * (d / 2 + garden / 2)
            if d < 7:
                x += lw; continue
            w = lw - gap * (0.6 if (name == 'semi-detached' and k % 2 == 0) else 1.0)
            hs = make_house(rng, cx, cz, rot, w, d, name)
            if 'wing' in hs and garden < hs['wing'][3] + 1.5:
                del hs['wing']
            houses.append(hs)
            if rng.random() < 0.45 and garden > 3 and z0 + 1.5 < tz < z1 - 1.5:   # a garden tree
                trees.append({'x': round(cx + rng.uniform(-2, 2), 1), 'z': round(tz, 1), 'r': round(rng.uniform(1.5, 2.6), 1), 's': species(rng)})
            x += lw
            k += 1


# ---------------- raster (the viewer uses the same rules) ----------------
NX, NZ = int(round(C / CELL)), int(round(W / CELL))


def rasterise(ops):
    grid = bytearray([ORDER.index('park')] * (NX * NZ))
    for op in ops:
        t = ORDER.index(op['t'])
        if op['k'] == 'r':
            i0, i1 = round(op['x0'] / CELL), round(op['x1'] / CELL)
            j0, j1 = max(0, round(op['z0'] / CELL)), min(NZ, round(op['z1'] / CELL))
            for j in range(j0, j1):
                row = j * NX
                if 0 <= i0 and i1 <= NX:
                    grid[row + i0:row + i1] = bytes([t]) * (i1 - i0)
                else:
                    for i in range(i0, i1):
                        grid[row + (i % NX)] = t
        elif op['k'] == 'e':
            for j in range(max(0, int((op['z'] - op['rz']) / CELL)), min(NZ, int((op['z'] + op['rz']) / CELL) + 1)):
                zc = (j + 0.5) * CELL
                for i in range(int((op['x'] - op['rx']) / CELL), int((op['x'] + op['rx']) / CELL) + 1):
                    xc = (i + 0.5) * CELL
                    if ((xc - op['x']) / op['rx']) ** 2 + ((zc - op['z']) / op['rz']) ** 2 <= 1:
                        grid[j * NX + (i % NX)] = t
        else:
            hw = op['w'] / 2
            for (ax, az), (bx, bz) in zip(op['pts'], op['pts'][1:]):
                for j in range(max(0, int((min(az, bz) - hw) / CELL)), min(NZ, int((max(az, bz) + hw) / CELL) + 1)):
                    zc = (j + 0.5) * CELL
                    for i in range(int((min(ax, bx) - hw) / CELL), int((max(ax, bx) + hw) / CELL) + 1):
                        if dist_seg((i + 0.5) * CELL, zc, ax, az, bx, bz) <= hw:
                            grid[j * NX + (i % NX)] = t
    return grid


strips = []
for sec in range(SECTIONS):
    ops, houses, trees, landings, labels, feat = generate(sec)
    strips.append({'ops': ops, 'houses': houses, 'trees': trees, 'landings': landings, 'labels': labels, **feat})

# a glass floor viewpoint: one hull panel replaced by glass, in the first sizeable park of section 1
PW = C / round(C / DR['panel_width_m'])
PL = W / round(W / DR['panel_length_m'])
park0 = next(op for op in strips[0]['ops'] if op['k'] == 'r' and op['t'] == 'park' and op.get('n', '').startswith('Park') and op['x1'] - op['x0'] > 2 * PW)
_pk = round((park0['x0'] + park0['x1']) / 2 / PW)
_row = max(0, min(int(W / PL) - 1, int(((park0['z0'] + park0['z1']) / 2) / PL)))
VIEW = (_pk * PW - PW / 2, _pk * PW + PW / 2, _row * PL, (_row + 1) * PL)
strips[0]['ops'].append({'k': 'r', 't': 'view', 'x0': round(VIEW[0], 2), 'x1': round(VIEW[1], 2), 'z0': round(VIEW[2], 2), 'z1': round(VIEW[3], 2), 'n': 'Glass floor viewpoint'})
strips[0]['labels'].append({'x': round((VIEW[0] + VIEW[1]) / 2, 1), 'z': round(min(W - 2, VIEW[3] + 3), 1), 'text': 'Glass floor'})
for s in strips:                                  # nothing stands on the glass floor
    s['trees'] = [t for t in s['trees'] if not (VIEW[0] - 2 < t['x'] < VIEW[1] + 2 and VIEW[2] - 2 < t['z'] < VIEW[3] + 2)] if s is strips[0] else s['trees']
    s['mounds'] = [mo for mo in s['mounds'] if not (s is strips[0] and VIEW[0] - mo['r'] < mo['x'] < VIEW[1] + mo['r'] and VIEW[2] - mo['r'] < mo['z'] < VIEW[3] + mo['r'])]

# ---------------- areas, people, space per person (section 1; all sections listed) ----------------
def measure(strip):
    grid = rasterise(strip['ops'])
    counts = [0] * len(ORDER)
    for v in grid:
        counts[v] += 1
    return {k: counts[i] * CELL * CELL for i, k in enumerate(ORDER)}


def floor_of(hs):
    return hs['w'] * hs['d'] + (hs['wing'][2] * hs['wing'][3] if 'wing' in hs else 0)


all_areas = [measure(s) for s in strips]
areas = {k: sum(a[k] for a in all_areas) / len(all_areas) for k in ORDER}
total = NX * NZ * CELL * CELL
home_floors = [sum(floor_of(h) for h in s['houses']) for s in strips]
for s, hf in zip(strips, home_floors):
    s['population'] = round(hf / LIVING_M2 / 10) * 10
    s['homes'] = len(s['houses'])
people = round(sum(s['population'] for s in strips) / len(strips) / 10) * 10
homes = round(sum(s['homes'] for s in strips) / len(strips))
home_floor = sum(home_floors) / len(strips)


def hall_floor(pred):
    out = 0.0
    for s in strips:
        for op in s['ops']:
            if op['k'] == 'r' and op['t'] in ('centre', 'utility') and pred(op):
                i = op.get('inset', 3.0)
                out += max(0, op['x1'] - op['x0'] - 2 * i) * max(0, op['z1'] - op['z0'] - 2 * i)
    return out / len(strips)


retail = hall_floor(lambda op: op.get('n', '').startswith(('Corner shop', 'Shopping street', 'Market')))
school = hall_floor(lambda op: 'School' in op.get('n', '') or 'Preschool' in op.get('n', ''))
health = hall_floor(lambda op: 'Clinic' in op.get('n', ''))
civic = hall_floor(lambda op: 'Library' in op.get('n', ''))
work = hall_floor(lambda op: 'Workshops' in op.get('n', '') or 'Offices' in op.get('n', ''))
streets = areas['path'] + areas['plaza'] + areas['service']
green = areas['park'] + areas['lawn'] + areas['water'] + areas['view']
pp = lambda v: round(v / people, 1)
BENCH = [
    {'what': 'Living floor', 'here_m2_per_person': pp(home_floor), 'benchmark': 'Sweden about 42 m2, EU about 40 m2 per person',
     'source': 'Statistics Sweden (SCB), living space per person; Eurostat/EEA housing statistics'},
    {'what': 'Shops (retail floor)', 'here_m2_per_person': pp(retail), 'benchmark': 'Europe about 1.2-1.8 m2, US about 2-2.5 m2 per person',
     'source': 'European retail density reports (Cushman & Wakefield, JLL); ICSC/CoStar for the US (about 23 sq ft per person)'},
    {'what': 'Schools and preschool', 'here_m2_per_person': pp(school), 'benchmark': 'about 8-12 m2 per pupil, pupils about 12 % of people: 1-1.5 m2 per person',
     'source': 'typical European school building norms; Swedish age structure (ages 1-16)'},
    {'what': 'Clinic and gym', 'here_m2_per_person': pp(health), 'benchmark': 'primary care about 0.2-0.5 m2 per person (assumption, a health centre per 5,000-10,000 people)', 'source': 'assumption'},
    {'what': 'Offices and workshops', 'here_m2_per_person': pp(work), 'benchmark': 'about 10-15 m2 per office worker; most work here is remote or in the utilities', 'source': 'European office space benchmarks'},
    {'what': 'Library and community hall', 'here_m2_per_person': pp(civic), 'benchmark': 'about 0.5-1 m2 per person (assumption)', 'source': 'assumption'},
    {'what': 'Green space (parks, lawns, ponds, viewpoint)', 'here_m2_per_person': pp(green),
     'benchmark': 'WHO: at least 9 m2 per person, about 50 m2 as an ideal', 'source': 'WHO urban green space figures as widely cited'},
    {'what': 'Streets, paths and plazas (share of land)', 'here_share_pct': round(100 * streets / total, 1),
     'benchmark': 'walkable cities about 20-30 % of land; UN-Habitat recommends about 30 % for streets',
     'source': 'UN-Habitat (2014), A New Strategy of Sustainable Neighbourhood Planning: Five Principles'},
]
TARGETS = {'Housing': 0.41, 'Green': 0.20, 'Movement': 0.22, 'Food': 0.065, 'Centres': 0.05, 'Utilities': 0.055}

# ---------------- the glass vault over the strip ----------------
SPAN = float(DR['vault'].get('span_m', W))       # design 5: one vault over the whole drum (default sections)
RISE = SPAN / 2 if DR['vault'].get('shape') == 'semicircle' else float(DR['vault']['rise_m'])
VR = (SPAN / 2) ** 2 / (2 * RISE) + RISE / 2
phi = math.asin(min(1, SPAN / 2 / VR))
seg = VR * VR / 2 * (2 * phi - math.sin(2 * phi))
hc = 4 * VR * math.sin(phi) ** 3 / (3 * (2 * phi - math.sin(2 * phi))) - (VR - RISE)
P = DR['atmosphere_kpa'] * 1000
air_rho = P * 0.0291 / (8.314 * 293)
vault_vol = seg * 2 * math.pi * (R - hc)
annulus_vol = math.pi * (R ** 2 - (R - 20) ** 2) * SPAN
h_at = lambda z: math.sqrt(max(0, VR ** 2 - (z - SPAN / 2) ** 2)) - (VR - RISE)
vault = {
    'span_m': SPAN, 'rise_m': RISE, 'radius_m': round(VR, 1), 'spans_drum': bool(DR['vault'].get('spans_drum')),
    'height_at_spoke_m': round(h_at(SPOKE_INSET), 1), 'height_at_houses_edge_m': round(h_at(SERVICE), 1),
    'section_m2': round(seg), 'volume_m3': round(vault_vol, -3), 'air_t': round(vault_vol * air_rho / 1000, -1),
    'annulus20_volume_m3': round(annulus_vol, -3), 'annulus20_air_t': round(annulus_vol * air_rho / 1000, -1),
    'tension_MN_per_m': round(P * VR / 1e6, 2), 'hull_tension_MN_per_m': round(P * R / 1e6, 2),
    'cable_spacing_m': DR['vault']['cable_spacing_m'], 'pane_m': DR['vault']['pane_m'], 'glass_mm': DR['vault']['glass_mm'],
    'shield_target_t_m2': 4.5,
}

st0 = strips[0]
city = {
    'name': 'Drum city plan (procedural)',
    'note': 'One 100 m section of the gravity drum per strip, unrolled. x runs around the circumference and wraps; z runs across the section from end wall A (0) to end wall B (100). Single-storey buildings only. Generated from fixed seeds by plan/make_city.py; land use is a list of drawing operations rasterised at 0.5 m.',
    'seed': SEED,
    'strip': {'length_m': round(C, 1), 'width_m': W, 'area_m2': round(total), 'radius_m': R, 'gravity_g': round(GRAVITY_G, 2), 'spin_rpm': DR['spin_rpm'], 'cell_m': CELL},
    'terrain': {'x': KX, 'z': KZ, 'off': OFF, 'max_grade': round(0.036, 3), 'relief_m': 3.2,
                'note': 'h(x, z) = sum a sin(2 pi k x / C + p) + sin(pi z / W) sum b sin(2 pi m x / C + q) + off; terraces, sunken plazas, stairs, ramps and hills are added per strip.'},
    'promenade': PROM,
    'layout': {'neighbourhoods': N_NB, 'lift_every_neighbourhoods': SPOKE_EVERY, 'neighbourhood_length_m': round(LH, 1), 'service_lane_m': SERVICE,
               'promenade_m': 16, 'promenade_lawn_m': 8, 'spoke_inset_from_end_wall_m': SPOKE_INSET, 'lift_plaza_m': [20, 14],
               'lifts': 'none: ships dock on the outside of the rim, cargo comes up through the floor' if RIM else f'{N_SPOKE} spoke lifts per end wall per section'},
    'housing': {'type': 'single-storey houses, each generated: footprint (some L-shaped), wall height 3.1-3.8 m, gable, hip, mono-pitch or flat roof, door and window layout, render, timber or brick, colours',
                'styles': {st[0]: sum(1 for h in st0['houses'] if h['style'] == st[0]) for st in STYLES},
                'roofs': {r: sum(1 for h in st0['houses'] if h['roof'] == r) for r in ('gable', 'hip', 'shed', 'flat')},
                'l_shaped': sum(1 for h in st0['houses'] if 'wing' in h),
                'floor_m2': round(home_floor / homes), 'homes': homes, 'people_per_home': round(people / homes, 2), 'storeys': 1,
                'room_height_m': 2.7, 'door_m': 2.1},
    'population': people,
    'per_person': {'total_m2': round(total / people), 'green_m2': round(green / people), 'home_floor_m2': round(home_floor / people)},
    'space_per_person': BENCH,
    'targets_share': TARGETS,
    'food': {'allotments_m2': round(areas['allot']), 'm2_per_person_for_full_diet': FOOD_M2_PER_PERSON,
             'share_grown_here': round(areas['allot'] / (people * FOOD_M2_PER_PERSON), 2),
             'note': 'The rest comes from a dedicated farm section (about one section in four), with layered growing under lamps where single-storey rules do not apply.'},
    'density_reference': {'source': 'NASA SP-413, Space Settlements: A Design Study (1977), Stanford torus: 10,000 people, about 67 m2 of projected area per person including agriculture, with multi-storey housing.', 'stanford_m2_per_person': 67},
    'types': TYPES,
    'areas_m2': {k: round(v) for k, v in areas.items()},
    'strips': strips,
    # section 1, for the plan page
    'ops': st0['ops'], 'houses': st0['houses'], 'trees': st0['trees'], 'landings': st0['landings'], 'labels': st0['labels'],
    'vault': vault,
}
(ROOT / 'station' / f'city{SUFFIX}.json').write_text(json.dumps(city, separators=(',', ':')), encoding='utf-8')
tpl = (ROOT / 'plan' / 'city-plan.template.html').read_text(encoding='utf-8')
page = dict(city); page.pop('strips'); page['strips0'] = {k: st0[k] for k in ('stairs', 'ramps', 'walls')}
(ROOT / 'plan' / f'city-plan{SUFFIX}.html').write_text(tpl.replace('/*CITY*/null', json.dumps(page, separators=(',', ':'))), encoding='utf-8')

grp = {}
for k, v in areas.items():
    grp[TYPES[k]['group']] = grp.get(TYPES[k]['group'], 0) + v
print(f'strip {C:.1f} x {W} m = {total:,.0f} m2; {SECTIONS} strips; homes {homes}, people {people}, trees {sum(len(s["trees"]) for s in strips) / len(strips):.0f}; terrain off {OFF} m')
for g, v in grp.items():
    print(f'  {g:10s} {100 * v / total:5.1f} %  (target {100 * TARGETS.get(g, 0):.1f} %)')
print(f'  per person {total / people:.0f} m2, living {home_floor / people:.1f} m2, green {green / people:.1f} m2, retail {retail / people:.2f} m2')
print(f'vault r {VR:.1f} m, rise {RISE} m, tension {P * VR / 1e6:.2f} MN/m; air {vault["air_t"]} t')
