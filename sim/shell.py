"""Membrane shell of revolution about the drum axis, and the spinning ring's in-plane modes.

Used by sim/cradle.py. numpy only.

Shell: the drum's cross-section is a closed polygon in the (r, z) plane (r from the
drum axis, z along it), turned once round the axis. Each polygon edge is a meridional
band carrying a meridional force F (N per radian of the drum, = N_phi r); each node is
a hoop ring carrying a ring force H (N, = N_theta times its share of meridian length).
Node equilibrium in r and z, per radian, gives 2n equations for n edge forces and n
ring forces. A closed section has one dependent equation (the axial loads on a whole
ring sum to zero), so the system can carry self-stress states; those are fixed by
compatibility (least complementary energy, i.e. the member stiffnesses), plus an
optional common prestress set at fabrication by the cable lengths.

Unlike the per-radian 2D arch in structure.py, this keeps the hoop direction, which
is how a spinning ring of mass really carries its own centrifugal load.
"""
import math

import numpy as np


def polygon_area(P):
    x, y = P[:, 0], P[:, 1]
    return 0.5 * np.sum(x * np.roll(y, -1) - np.roll(x, -1) * y)


def solve_membrane(P, p_air, body_kg_m2, omega, flex_edge=None, flex_node=None, prestress=0.0, null_dir=None):
    """P: (n,2) closed polygon (r, z), counter-clockwise (enclosed air on the left).
    p_air: pressure inside (Pa). body_kg_m2: (n,) mass per m2 on each edge (spin load
    outward, omega^2 r). flex_edge, flex_node: flexibilities used to fix self-stress
    (L/(E A) style); None = equal. Returns dict with F (edge, N/rad), H (node ring force N),
    N_phi (edge, N/m), N_theta (node, N/m), residual, null space size."""
    n = len(P)
    nxt = np.roll(np.arange(n), -1)
    d = P[nxt] - P                                   # edge vectors
    L = np.linalg.norm(d, axis=1)
    e = d / L[:, None]
    rm = (P[:, 0] + P[nxt, 0]) / 2
    nout = np.c_[e[:, 1], -e[:, 0]]                  # outward normal of a CCW polygon
    # loads per radian on each edge, half to each end node
    f_edge = p_air * (L * rm)[:, None] * nout
    f_edge[:, 0] += body_kg_m2 * L * rm * omega**2 * rm
    f = np.zeros((n, 2))
    f += f_edge / 2
    f[nxt] += f_edge / 2
    # equilibrium matrix: unknowns x = [F_0..F_n-1, H_0..H_n-1]
    A = np.zeros((2 * n, 2 * n))
    for s in range(n):
        i, j = s, nxt[s]
        A[2 * i:2 * i + 2, s] += e[s]                # edge tension pulls node i toward j
        A[2 * j:2 * j + 2, s] -= e[s]
    for j in range(n):
        A[2 * j, n + j] = -1.0                       # ring tension pulls the node toward the axis
    b = -f.reshape(-1)
    U, S, Vt = np.linalg.svd(A)
    tol = S.max() * 1e-10
    rank = int((S > tol).sum())
    x0 = Vt[:rank].T @ ((U[:, :rank].T @ b) / S[:rank])
    Nul = Vt[rank:].T                                # self-stress states
    if Nul.shape[1]:
        fe = np.ones(n) if flex_edge is None else flex_edge
        fn = np.ones(n) if flex_node is None else flex_node
        Wf = np.r_[fe, fn]
        # minimise sum flex * x^2 over x0 + Nul c
        Q = Nul.T @ (Wf[:, None] * Nul)
        c = -np.linalg.solve(Q, Nul.T @ (Wf * x0))
        x = x0 + Nul @ c
        if prestress and null_dir is not None:
            x = x + prestress * null_dir
    else:
        x = x0
    res = np.abs(A @ x - b).max() / max(1.0, np.abs(b).max())
    F, H = x[:n], x[n:]
    ds_node = (L + np.roll(L, 1)) / 2
    return {"F": F, "H": H, "N_phi": F / rm, "N_theta": H / ds_node, "L": L, "rm": rm, "e": e,
            "ds_node": ds_node, "residual": res, "null": Nul, "f": f}


# ---------------------------------------------------------------------------
# In-plane modes of a spinning ring (rotating frame), inextensional, with Coriolis
# ---------------------------------------------------------------------------
def ring_K(n, m, Om, T_extra, EI, R):
    """Generalised stiffness per unit length for radial amplitude a of mode n:
    spin (centrifugal tension against centrifugal force) m Om^2 (n^2 - 3), which makes
    the backward wave stand exactly still in space (a moving loop of chain, the
    'lariat'); tension beyond the spin's own (pressure) (n^2-1) T/R^2; bending
    (n^2-1)^2 EI/R^4."""
    return m * Om**2 * (n**2 - 3) + (n**2 - 1) * T_extra / R**2 + (n**2 - 1)**2 * EI / R**4


def ring_freqs(n, m, Om, T_extra, EI, R):
    """Rotating-frame frequencies (rad/s) of the pattern exp(i w t) for mode n: w = n x
    (pattern speed relative to the drum). Returns (backward, forward)."""
    K = ring_K(n, m, Om, T_extra, EI, R)
    disc = 4 * n**2 * Om**2 + n**2 * (n**2 + 1) * K / m
    s = math.sqrt(disc)
    return (-2 * n * Om - s) / (n**2 + 1), (-2 * n * Om + s) / (n**2 + 1)


def tide_response(m, Om, T_extra, EI, R, n_orb, sense=+1, zeta=0.02):
    """Ovalisation amplitude (m) of the n = 2 mode under the Earth's gravity gradient,
    which turns past the drum at 2 (sense n_orb - Om) in the drum's frame.
    sense +1: the drum spins the same way as it orbits; -1: the other way."""
    n = 2
    K = ring_K(n, m, Om, T_extra, EI, R)
    Me = m * (n**2 + 1) / n**2
    G = m * Om / n
    w = n * (sense * n_orb - Om)
    wb, wf = ring_freqs(n, m, Om, T_extra, EI, R)
    wn = wb if abs(w - wb) < abs(w - wf) else wf
    Q = 9 / 8 * m * n_orb**2 * R
    D = 0.5 * K - 0.5 * Me * w**2 - 2 * G * w + 1j * zeta * Me * abs(wn) * w
    D0 = 0.5 * K - 0.5 * Me * w**2 - 2 * G * w
    return {"amp_m": abs(Q / D), "amp_undamped_m": abs(Q / D0) if D0 else float("inf"), "w_force": w,
            "w_back": wb, "w_fwd": wf, "detune": (w - wn) / wn}


def discrete_ring_modes(N, R, m, Om, p, EA_factor=1e4):
    """Check of ring_freqs: N beads on springs, pretensioned by spin and pressure, in the
    rotating frame with Coriolis and centrifugal terms and follower pressure. Returns the
    rotating-frame frequencies of the n = 2 waves (backward, forward)."""
    th = 2 * np.pi * np.arange(N) / N
    X = np.c_[R * np.cos(th), R * np.sin(th)]
    ds = 2 * np.pi * R / N
    M = m * ds
    edge = 2 * R * math.sin(math.pi / N)
    # pretension for equilibrium: 2 T sin(pi/N) = M Om^2 R (spin) + p * edge * cos(pi/N) (pressure on two half edges)
    T0 = (M * Om**2 * R + p * edge * math.cos(math.pi / N)) / (2 * math.sin(math.pi / N))
    K = np.zeros((2 * N, 2 * N))
    EA = EA_factor * T0
    for i in range(N):
        j = (i + 1) % N
        dd = X[j] - X[i]
        Lx = np.linalg.norm(dd)
        ee = dd / Lx
        k = EA / Lx * np.outer(ee, ee) + T0 / Lx * (np.eye(2) - np.outer(ee, ee))
        for a_, b_, sg in ((i, i, 1), (j, j, 1), (i, j, -1), (j, i, -1)):
            K[2 * a_:2 * a_ + 2, 2 * b_:2 * b_ + 2] += sg * k
    J = np.array([[0.0, 1.0], [-1.0, 0.0]])
    for i in range(N):
        ip, im = (i + 1) % N, (i - 1) % N
        # follower pressure force on node i: (p/2) J (x_ip - x_im); stiffness is minus its derivative
        K[2 * i:2 * i + 2, 2 * ip:2 * ip + 2] -= p / 2 * J
        K[2 * i:2 * i + 2, 2 * im:2 * im + 2] += p / 2 * J
    for i in range(N):
        K[2 * i:2 * i + 2, 2 * i:2 * i + 2] -= M * Om**2 * np.eye(2)
    Gm = np.zeros((2 * N, 2 * N))
    for i in range(N):
        Gm[2 * i:2 * i + 2, 2 * i:2 * i + 2] = 2 * M * Om * np.array([[0.0, -1.0], [1.0, 0.0]])
    Minv = 1 / M
    Asys = np.block([[np.zeros((2 * N, 2 * N)), np.eye(2 * N)], [-Minv * K, -Minv * Gm]])
    lam, V = np.linalg.eig(Asys)
    out = []
    for k_ in range(len(lam)):
        w = lam[k_].imag
        if w <= 1e-9 or abs(lam[k_].real) > 1e-6 * max(1.0, abs(w)):
            continue
        x = V[:2 * N, k_].reshape(N, 2)
        wr = x[:, 0] * np.cos(th) + x[:, 1] * np.sin(th)            # radial displacement
        c2 = np.abs(np.sum(wr * np.exp(-2j * th)))                   # e^{i 2 theta} content
        c2m = np.abs(np.sum(wr * np.exp(2j * th)))
        tot = np.sqrt(np.sum(np.abs(wr)**2) * N)
        if (c2 + c2m) / tot > 0.9:
            # pattern travels with +theta if the radial field is ~ e^{i(2 theta + w t)}?  e^{lam t} = e^{i w t};
            # field ~ A e^{i 2 theta} -> pattern speed -w/2 ; ~ A e^{-i 2 theta} -> +w/2
            sign = -1 if c2 > c2m else +1
            out.append(sign * w)
    out = sorted(set(round(v, 12) for v in out))
    return out
