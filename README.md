# starship-station

A single space station module that launches whole inside one Starship V3
(Block 3) payload bay and never expands in orbit: no inflatables, no
deployable arrays. Power and heat rejection are body-mounted on the hull.

Current state: an **empty pressurised container** (bare walls, ring frames and
stringers, two docking ports, six windows, RCS quads). No interior yet.

- `docs/starship-v3-constraints.md` - bay envelope and mass limits, with sources
- `station/station.json` - the station's dimensions, orbit and mass budget (single source of truth)
- `station/ring.json` - design 2, the 24-module gravity ring (nodes, spokes, spin, launch packing)
- `src/` - viewer page and 3D code (three.js, procedural Earth, sun, eclipses)
- `vendor/three/` - three.js r170 (MIT), inlined at build time

## Build and view

    python build.py

checks the station against the V3 limits (fails if it does not fit) and writes
`dist/station.html`, one self-contained file that opens straight from disk.

The page opens on a menu with one tile per design (add `#module` or `#ring`
to the address to skip it):

1. **Single module** - one empty module, 17 m x 7.6 m, 1 launch, microgravity.
2. **Gravity ring** - 24 modules as a 157 m ring with a hub and four spokes,
   2 rpm (0.35 g, comfortable for nearly everyone) or 3 rpm (0.79 g after
   adaptation), 30 launches. **Ride along** turns the camera with the ring.

**Construction** (either design, or add `/build` to the address, e.g.
`#ring/build`) plays the assembly: each Starship climbs up from Earth, parks,
opens its payload doors, a free-flying tug reaches in with its robot arm,
lifts the payload out and docks it (or places each spoke segment and corner
node of a bundle), the tug returns and the ship leaves. The ring is built hub
first, then spokes, nodes and the 24 modules, and finally spins up to 2 rpm.
Play/Pause, a timeline slider you can scrub both ways, and 1x/4x/16x speed.

In the page: drag to orbit, scroll or pinch to zoom, arrow keys also work.
**Cutaway** opens the hull to show the empty interior, **Starship bay fit**
overlays the 8 m payload envelope.
