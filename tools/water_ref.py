"""Reference for the water shield's optics: whole rays through the shield, worked out independently of the page.

The page (src/app.js, waterTrace) follows a ray by sphere tracing on distance functions. This file
does the same physics a different way: exact intersections of the ray with the layer surfaces (the
arch's two skins are tori round the drum's axis: a quartic, solved with numpy and polished with
Newton; the tanks are cylinders and planes), then at each surface Fresnel for unpolarised light at
glass and water, refraction (Snell, total internal reflection where it happens) and Beer-Lambert in
the water. Geometry comes from station/<drum>.json, not from the page.

    python tools/water_ref.py            prints the reference for the test rays
"""
import json
import math
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent


def geometry(drum="drum5", sections=None):
    D = json.loads((ROOT / "station" / f"{drum}.json").read_text(encoding="utf-8"))
    sh, v = D["shield"], D["vault"]
    n = sections or D.get("default_sections", D["sections_options"][0])
    R, L = D["radius_m"], n * D["section_length_m"]
    span = L if v.get("spans_drum") else D["section_length_m"]
    rise = span / 2 if v.get("shape") == "semicircle" else v["rise_m"]
    r = (span / 2) ** 2 / (2 * rise) + rise / 2
    arches = 1 if v.get("spans_drum") else n
    layers = []
    for spec in sh["layers"]:
        if spec["shape"] == "arch":
            layers += [dict(kind="arch", rc=R - (rise - r), zc=-L / 2 + (k + 0.5) * span, r=r, w=sh["water_m"], rho_max=R) for k in range(arches)]
        elif spec["shape"] == "band":
            layers.append(dict(kind="band", a=R, b=R + sh["tank_depth_m"], z0=-L / 2, z1=L / 2))
    return dict(R=R, L=L, layers=layers, n=sh["refractive_index"], glass=sh["glass_index"], absorb=sh["absorption_per_m_rgb"])


def in_layer(L, p):
    x, y, z = p
    rho = math.hypot(x, y)
    if L["kind"] == "arch":
        q = math.hypot(rho - L["rc"], z - L["zc"])
        return L["r"] <= q <= L["r"] + L["w"] and rho <= L["rho_max"]
    return L["a"] <= rho <= L["b"] and L["z0"] <= z <= L["z1"]


def inside(G, p):
    return any(in_layer(L, p) for L in G["layers"])


def torus_hits(o, d, rc, zc, a):
    ox, oy, oz = o[0], o[1], o[2] - zc
    dx, dy, dz = d
    B = 2 * (ox * dx + oy * dy + oz * dz)
    C = ox * ox + oy * oy + oz * oz + rc * rc - a * a
    k = 4 * rc * rc
    coeffs = [1.0, 2 * B, B * B + 2 * C - k * (dx * dx + dy * dy), 2 * B * C - k * 2 * (ox * dx + oy * dy), C * C - k * (ox * ox + oy * oy)]
    out = []
    for t in np.roots(coeffs):
        if abs(t.imag) > 1e-3 * max(1.0, abs(t.real)):
            continue
        t = t.real
        for _ in range(8):                         # Newton on the exact distance to the torus surface
            p = [o[i] + t * d[i] for i in range(3)]
            rho = math.hypot(p[0], p[1])
            q = math.hypot(rho - rc, p[2] - zc)
            if q == 0 or rho == 0:
                break
            g = ((rho - rc) / q * (p[0] * d[0] + p[1] * d[1]) / rho + (p[2] - zc) / q * d[2])
            if abs(g) < 1e-9:
                break
            t -= (q - a) / g
        out.append(t)
    return out


def cyl_hits(o, d, r):
    A = d[0] ** 2 + d[1] ** 2
    B = o[0] * d[0] + o[1] * d[1]
    C = o[0] ** 2 + o[1] ** 2 - r * r
    if A < 1e-12 or B * B - A * C < 0:
        return []
    s = math.sqrt(B * B - A * C)
    return [(-B - s) / A, (-B + s) / A]


def candidates(G, o, d):
    ts = []
    for L in G["layers"]:
        if L["kind"] == "arch":
            ts += torus_hits(o, d, L["rc"], L["zc"], L["r"]) + torus_hits(o, d, L["rc"], L["zc"], L["r"] + L["w"]) + cyl_hits(o, d, L["rho_max"])
        else:
            ts += cyl_hits(o, d, L["a"]) + cyl_hits(o, d, L["b"])
            if abs(d[2]) > 1e-12:
                ts += [(L["z0"] - o[2]) / d[2], (L["z1"] - o[2]) / d[2]]
    return sorted(t for t in ts if t > 1e-6)


def normal_out(G, p, d):
    """Unit normal of the surface the ray crosses at p (the layer whose inside changes there), pointing out of the water."""
    e = 1e-5
    L = next(L for L in G["layers"] if in_layer(L, [p[i] - e * d[i] for i in range(3)]) != in_layer(L, [p[i] + e * d[i] for i in range(3)]))
    x, y, z = p
    rho = math.hypot(x, y)
    if L["kind"] == "arch":
        q = math.hypot(rho - L["rc"], z - L["zc"])
        g = [(rho - L["rc"]) / q * x / rho, (rho - L["rc"]) / q * y / rho, (z - L["zc"]) / q]
        opts = [(abs(q - L["r"]), [-c for c in g]), (abs(q - L["r"] - L["w"]), g), (abs(rho - L["rho_max"]), [x / rho, y / rho, 0.0])]
    else:
        opts = [(abs(rho - L["a"]), [-x / rho, -y / rho, 0]), (abs(rho - L["b"]), [x / rho, y / rho, 0]),
                (abs(z - L["z0"]), [0, 0, -1]), (abs(z - L["z1"]), [0, 0, 1])]
    return min(opts, key=lambda o: o[0])[1]


def end_face(G, p, d):
    """True where the ray crosses an arch layer at its cut (the floor under it), not at one of its skins."""
    e = 1e-5
    L = next(L for L in G["layers"] if in_layer(L, [p[i] - e * d[i] for i in range(3)]) != in_layer(L, [p[i] + e * d[i] for i in range(3)]))
    if L["kind"] != "arch":
        return False
    rho = math.hypot(p[0], p[1])
    q = math.hypot(rho - L["rc"], p[2] - L["zc"])
    return min(abs(q - L["r"]), abs(q - L["r"] - L["w"])) > 0.02 and abs(rho - L["rho_max"]) < 0.02


def fresnel(ci, n1, n2):
    s2 = (n1 / n2) ** 2 * (1 - ci * ci)
    if s2 >= 1:
        return 1.0
    ct = math.sqrt(1 - s2)
    rs = (n1 * ci - n2 * ct) / (n1 * ci + n2 * ct)
    rp = (n1 * ct - n2 * ci) / (n1 * ct + n2 * ci)
    return 0.5 * (rs * rs + rp * rp)


def skin_t(co, n, g):
    cg = math.sqrt(1 - (1 - co * co) / (g * g))
    return (1 - fresnel(co, 1, g)) * (1 - fresnel(cg, g, n))


def dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def refract(d, nrm, eta):                          # nrm against d, as GLSL's refract
    c = dot(nrm, d)
    k = 1 - eta * eta * (1 - c * c)
    if k < 0:
        return None
    f = eta * c + math.sqrt(k)
    return [eta * d[i] - f * nrm[i] for i in range(3)]


def trace(G, o, d, t_end):
    """What gets through (RGB), the share mirrored at the first surface met (RGB), surfaces entered, end point and direction."""
    n, g, ab = G["n"], G["glass"], G["absorb"]
    m = math.sqrt(dot(d, d))
    d = [c / m for c in d]
    p, T, Rk, n_in, tr = list(o), [1.0, 1.0, 1.0], [0.0, 0.0, 0.0], 0, 0.0
    in_w = inside(G, p)
    for _ in range(64):
        ts = [t for t in candidates(G, p, d) if inside(G, [p[i] + (t - 1e-5) * d[i] for i in range(3)]) != inside(G, [p[i] + (t + 1e-5) * d[i] for i in range(3)])]
        if not ts or tr + ts[0] >= t_end:
            step = t_end - tr
            if in_w:
                T = [T[k] * math.exp(-ab[k] * step) for k in range(3)]
            p = [p[i] + step * d[i] for i in range(3)]
            break
        t = ts[0]
        if in_w:
            T = [T[k] * math.exp(-ab[k] * t) for k in range(3)]
        p = [p[i] + t * d[i] for i in range(3)]
        tr += t
        nrm = normal_out(G, p, d)
        if end_face(G, p, d) and not (not in_w and t_end - tr < 0.25):   # the water ends against its sill: opaque
            T = [0.0, 0.0, 0.0]
            break
        if not in_w:
            if t_end - tr < 0.25:                  # the solid thing seen is this surface: nothing crossed
                break
            ci = max(1e-3, -dot(d, nrm))
            tt = skin_t(ci, n, g)
            if n_in == 0:
                Rk = [T[k] * (1 - tt) for k in range(3)]
            T = [c * tt for c in T]
            d = refract(d, nrm, 1 / n)
            in_w, n_in = True, n_in + 1
        else:
            neg = [-c for c in nrm]
            e = refract(d, neg, n)
            if e is None:
                c = 2 * dot(neg, d)
                d = [d[i] - c * neg[i] for i in range(3)]
            else:
                tt = skin_t(max(1e-3, dot(e, nrm)), n, g)
                T = [c * tt for c in T]
                d, in_w = e, False
        p = [p[i] + 1e-4 * d[i] for i in range(3)]
        tr += 1e-4
    return dict(T=T, Rk=Rk, nIn=n_in, p=p, d=d)


def test_rays(G):
    """Rays in the drum's own frame (x round the drum's floor at angle 0, z along the axis), named for what they test."""
    R = G["R"]
    up = R - 2
    return [
        ("up through both vaults", [up, 0, 0], [-1, 0, 0], 2 * up - 3),
        ("oblique out through one", [up, 0, 0], [-0.5, 0, 0.866], 1500),
        ("shallow, the vault's foot", [up, 0, -60], [-0.6, 0, 1], 400),
        ("edge-on from outside", [R - 71, 0, 1500], [0.002, 0, -1], 1480),
        ("grazing chord near the crown", [R - 104, 0, 600], [0, 0, -1], 1200),
        ("two layers, skew", [up, 0, -50], [-1, 0.1, 0.05], 1300),
        ("down through the floor tanks", [R - 0.5, 0, 0], [1, 0, 0], 20),
    ]


if __name__ == "__main__":
    G = geometry()
    for name, o, d, t in test_rays(G):
        r = trace(G, o, d, t)
        print(f"{name:32s} T={[round(float(x), 4) for x in r['T']]} Rk={[round(float(x), 4) for x in r['Rk']]} in={r['nIn']}")
