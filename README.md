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
to the address to skip it; `#ring2` for design 3):

1. **Single module** - one empty module, 17 m x 7.6 m, 1 launch, microgravity.
2. **Gravity ring, corner nodes** - 24 modules as a 157 m ring with a hub and four spokes,
   2 rpm (0.35 g, comfortable for nearly everyone) or 3 rpm (0.79 g after
   adaptation), 30 launches. **Ride along** turns the camera with the ring.
3. **Gravity ring, tilted ports** - no corner nodes: each module's end ports
   are tilted 7.5 degrees so modules dock straight to each other, and the
   spokes end at side ports on four modules. 137 m, 0.30 g at 2 rpm,
   28 launches, ~1,111 t, about 67 hours of assembly. (Design 2 is kept as
   the earlier version; git tag `v2-ring-with-nodes`.)
4. **Gravity drum** (`station/drum.json`) - the long-term, larger shape: a
   448 m drum spinning at 2 rpm for 1.0 g, built from repeating 100 m
   sections. Each section is 1,407 m around x 100 m = 14.1 ha of floor, with
   a 20 m high pressurised habitat at the rim (56.5 kPa exploration
   atmosphere), hull panels of 8 x 16.7 m flat-packed in Starships (176
   around x 6 per section), about 24,500 t and 272 launches for the first
   section, no radiation shielding yet. Sections 1/2/4 buttons; Ride along
   stands you on the floor. **Construction** plays the whole build: waves of
   10 Starships parked off the open ends, 20 assembly tugs (two per ship)
   flying every part into place - hub, spoke lift shafts, the floor ring by
   ring, the interior (prefab blocks in three sizes that fit a Starship bay:
   6 m, 12 m and 16 m long, the largest with panoramic windows, stacked into
   two- and three-storey compartments, about 470 per section), the ceiling,
   the end walls - then pressurising and a 24 h spin-up. One section: 37
   waves, about 160 h of work, day 38 at one wave a day.

**Construction** (either design, or add `/build` to the address, e.g.
`#ring/build`) plays the assembly, planned in real seconds with simple physics
and played back with the same Speed control as the orbit (1x, 60x, 600x,
3000x; construction starts at 600x). Pause or Space freezes everything:

- each Starship makes a slow proximity approach (45 min) and docks at the
  hub's lower port; the first one parks and the hub flies itself out
- a free-flying assembly tug (6 t dry, 600 kg propellant, Isp 310 s, 1.8 kN)
  with a robot arm moves every part: it turns the whole stack before a burn,
  burns, coasts while flipping 180 degrees (a loaded stack turns at about
  0.5 deg/s), brakes, creeps in on small thrusters and berths
- propellant follows the rocket equation and is topped up from every Starship
- the ring grows as four connected arcs out from the spoke tips; spare corner
  nodes wait on a rack by the hub, and each module is followed by its node
- rim thrusters finally spin the ring up to 2 rpm (1.5 h)
- the tug's transfers follow Clohessy-Wiltshire relative motion: two burns
  with a coast along a curved orbital arc (drawn dashed); slow thruster
  moves pay a station-keeping cost against orbital drift
- launches fly on a calendar (every day, 3 days or week; default daily):
  design 3 completes on about day 28 (27 weeks at weekly), design 2 a few
  days later; each wait plays as a short hold and the calendar jumps ahead

About 105 hours of active work (design 2). The slider scrubs
both ways; the label shows launch, phase, mission time and tug propellant.

**Costs** (`station/costs.json`, sources and reasoning inside): the data
panel shows a cost breakdown with two scenarios, *Stated goals* (e.g. Musk's
"under $10M per Starship flight", Vast's sub-$5M hull) and *Cheap &
abundant* (design to cost for cheap, frequent launches: $20M flights, steel
mass-produced modules, fix in orbit) and *Realistic
near-term* (current ~$70M per flight, traditional-vendor module costs). Starship
fuel is counted as one third of each launch's transport cost. During
construction a "Spent so far" bar starts at the start price (the tug plus the
hub's launch) and adds each launch, its payload, tug refuels and the spin-up
propellant as they happen. Realistic totals: about $7.4 B (design 3), $8.2 B
(design 2); cheap & abundant: about $2.2 B / $2.4 B; stated goals: about $1 B.

In the page: drag to orbit, scroll or pinch to zoom, arrow keys also work.
**Cutaway** opens the hull to show the empty interior, **Starship bay fit**
overlays the 8 m payload envelope.
