# starship-station

A single space station module that launches whole inside one Starship V3
(Block 3) payload bay and never expands in orbit: no inflatables, no
deployable arrays. Power and heat rejection are body-mounted on the hull.

Current state: an **empty pressurised container** (bare walls, ring frames and
stringers, two docking ports, six windows, RCS quads). No interior yet.

- `docs/starship-v3-constraints.md` - bay envelope and mass limits, with sources
- `station/station.json` - the station's dimensions, orbit and mass budget (single source of truth)
- `src/` - viewer page and 3D code (three.js, procedural Earth, sun, eclipses)
- `vendor/three/` - three.js r170 (MIT), inlined at build time

## Build and view

    python build.py

checks the station against the V3 limits (fails if it does not fit) and writes
`dist/station.html`, one self-contained file that opens straight from disk.

In the page: drag to orbit, scroll or pinch to zoom, arrow keys also work.
**Cutaway** opens the hull to show the empty interior, **Starship bay fit**
overlays the 8 m payload envelope.
