"""Small finite-element and form-finding tools for sim/structure.py (numpy only).

- frame2d: plane frame elements (axial + Euler-Bernoulli bending), for the vault
  arch and the drum ring in its own plane
- beam_on_foundation: a beam on an elastic (Winkler) foundation, which is exactly
  the equation of an axisymmetric thin cylinder: D w'''' + (E t / R^2) w = q
- cable_dr: a tension-only cable found by dynamic relaxation (geometric
  nonlinear), for the cable-net check
"""
import numpy as np


def frame2d(xy, elems, loads, fixed, springs=None):
    """xy: (n,2) node coordinates. elems: list of (i, j, EA, EI).
    loads: (n,3) nodal forces (fx, fy, moment). fixed: list of global dof indices.
    springs: optional {dof: stiffness}. Returns displacements (n,3) and element end
    forces as list of (N, V1, M1, V2, M2): internal axial force (tension positive),
    shear, and internal bending moment at each end, one sign convention along the member."""
    n = len(xy)
    K = np.zeros((3 * n, 3 * n))
    T_all = []
    for (i, j, EA, EI) in elems:
        d = xy[j] - xy[i]
        L = np.hypot(*d)
        c, s = d / L
        k = np.array([
            [EA / L, 0, 0, -EA / L, 0, 0],
            [0, 12 * EI / L**3, 6 * EI / L**2, 0, -12 * EI / L**3, 6 * EI / L**2],
            [0, 6 * EI / L**2, 4 * EI / L, 0, -6 * EI / L**2, 2 * EI / L],
            [-EA / L, 0, 0, EA / L, 0, 0],
            [0, -12 * EI / L**3, -6 * EI / L**2, 0, 12 * EI / L**3, -6 * EI / L**2],
            [0, 6 * EI / L**2, 2 * EI / L, 0, -6 * EI / L**2, 4 * EI / L]])
        T = np.zeros((6, 6))
        T[0, :2] = [c, s]; T[1, :2] = [-s, c]; T[2, 2] = 1
        T[3:, 3:] = T[:3, :3]
        dofs = [3 * i, 3 * i + 1, 3 * i + 2, 3 * j, 3 * j + 1, 3 * j + 2]
        K[np.ix_(dofs, dofs)] += T.T @ k @ T
        T_all.append((dofs, T, k))
    if springs:
        for dof, kk in springs.items():
            K[dof, dof] += kk
    f = np.asarray(loads, float).reshape(-1)
    free = np.setdiff1d(np.arange(3 * n), fixed)
    u = np.zeros(3 * n)
    u[free] = np.linalg.solve(K[np.ix_(free, free)], f[free])
    react = K @ u - f
    forces = []
    for dofs, T, k in T_all:
        fl = k @ (T @ u[dofs])
        # internal forces: N tension positive; M as the internal moment at each end (same sign convention along the member)
        forces.append((fl[3], fl[1], -fl[2], -fl[4], fl[5]))
    return u.reshape(n, 3), forces, react.reshape(n, 3)


def beam_on_foundation(length, n_el, EI, k_found, q, end_forces=(0.0, 0.0), end_springs=(0.0, 0.0)):
    """Hermite beam elements on a Winkler foundation. q(x) distributed load
    (positive = same direction as w), end_forces: point loads at x=0 and x=L,
    end_springs: extra point springs there (an end ring). Free ends.
    Returns x, w, M (= EI w''), V (= EI w''')."""
    L = length / n_el
    n = n_el + 1
    K = np.zeros((2 * n, 2 * n))
    F = np.zeros(2 * n)
    kb = EI / L**3 * np.array([[12, 6 * L, -12, 6 * L], [6 * L, 4 * L**2, -6 * L, 2 * L**2],
                               [-12, -6 * L, 12, -6 * L], [6 * L, 2 * L**2, -6 * L, 4 * L**2]])
    kf = k_found * L / 420 * np.array([[156, 22 * L, 54, -13 * L], [22 * L, 4 * L**2, 13 * L, -3 * L**2],
                                       [54, 13 * L, 156, -22 * L], [-13 * L, -3 * L**2, -22 * L, 4 * L**2]])
    xs = np.linspace(0, length, n)
    for e in range(n_el):
        dofs = [2 * e, 2 * e + 1, 2 * e + 2, 2 * e + 3]
        K[np.ix_(dofs, dofs)] += kb + kf
        qm = q((xs[e] + xs[e + 1]) / 2)
        F[dofs] += qm * np.array([L / 2, L**2 / 12, L / 2, -L**2 / 12])
    F[0] += end_forces[0]; F[-2] += end_forces[1]
    K[0, 0] += end_springs[0]; K[-2, -2] += end_springs[1]
    u = np.linalg.solve(K, F)
    w = u[0::2]
    # curvature and shear from the element shape functions, at element midpoints
    M = np.zeros(n_el); V = np.zeros(n_el)
    for e in range(n_el):
        w1, t1, w2, t2 = u[2 * e:2 * e + 4]
        xi = 0.5                       # w'' at the element midpoint; w''' is constant in a Hermite element
        N2 = np.array([(-6 + 12 * xi) / L**2, (-4 + 6 * xi) / L, (6 - 12 * xi) / L**2, (-2 + 6 * xi) / L])
        N3 = np.array([12 / L**3, 6 / L**2, -12 / L**3, 6 / L**2])
        M[e] = EI * N2 @ np.array([w1, t1, w2, t2])
        V[e] = EI * N3 @ np.array([w1, t1, w2, t2])
    return xs, w, (xs[:-1] + xs[1:]) / 2, M, V


def cable_dr(p0, p1, n_seg, EA, load_fn, iters=200000, tol=1e-7):
    """Tension-only cable from p0 to p1 (fixed ends), n_seg segments, found by
    dynamic relaxation with kinetic damping. load_fn(points, tangents) returns
    nodal forces (n,2) for the current shape (follower loads allowed).
    Returns points (n,2) and segment tensions."""
    n = n_seg + 1
    t = np.linspace(0, 1, n)
    P = p0[None, :] * (1 - t[:, None]) + p1[None, :] * t[:, None]
    # start from a gentle arc so pressure has a direction to push
    mid = (p0 + p1) / 2
    span = np.linalg.norm(p1 - p0)
    nrm = np.array([-(p1 - p0)[1], (p1 - p0)[0]]) / span
    P = P + nrm[None, :] * (0.2 * span * np.sin(np.pi * t))[:, None]
    L0 = np.full(n_seg, np.linalg.norm(p1 - p0) / n_seg * 0.999)   # rest length: slightly short so it carries tension from the start
    v = np.zeros_like(P)
    mass = EA / L0.mean() * 2.0                                      # fictitious nodal mass for stable steps of dt = 1
    ke_prev = 0.0
    for it in range(iters):
        d = P[1:] - P[:-1]
        Ls = np.linalg.norm(d, axis=1)
        T = np.maximum(0.0, EA * (Ls - L0) / L0)
        u = d / Ls[:, None]
        R = np.zeros_like(P)
        R[:-1] += T[:, None] * u
        R[1:] -= T[:, None] * u
        tang = np.zeros_like(P)
        tang[1:-1] = P[2:] - P[:-2]
        tang[0] = P[1] - P[0]; tang[-1] = P[-1] - P[-2]
        R += load_fn(P, tang)
        R[0] = 0; R[-1] = 0
        v += R / mass
        ke = (v**2).sum()
        if ke < ke_prev:          # kinetic damping: stop at each energy peak
            v[:] = 0
        ke_prev = ke
        P += v
        if it > 1000 and np.abs(R).max() < tol * EA:
            break
    d = P[1:] - P[:-1]
    Ls = np.linalg.norm(d, axis=1)
    T = np.maximum(0.0, EA * (Ls - L0) / L0)
    return P, T, it
