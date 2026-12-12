# sim: structural integrity of the design 5 drum

    python sim/structure.py

prints every table in `docs/structure-2026-12-12.md` and writes `sim/results.json`
(numpy only; about a minute). Inputs: `station/drum5.json` (geometry, spin, air,
city loads) and `sim/inputs.json` (materials, the 5 m water shield, catch, debris,
thermal; each with its reason).

- `structure.py` - load cases, the models below, sizing, masses, failure cases
- `fem.py` - the numerical tools: plane frame elements (vault arch, drum ring), a beam
  on an elastic foundation (the axisymmetric floor shell), a tension-only cable found
  by dynamic relaxation (cable-net check)

Each tool is checked against a known answer at the top of every run (spinning
pressurised ring, pinched ring, edge-loaded cylinder, cable under pressure); all agree
within 0.03 %.

Concept level: linear elastic (except the cable check), thin-shell, plate and ring
theory, per-radian 2D model of the vault. Not a certification analysis; what it leaves
out is listed in the doc.
