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
4. **Gravity drum** (`station/drum.json`, city in `station/city.json`) - the
   long-term, larger shape: a 448 m drum spinning at 2 rpm for 1.0 g, built
   from repeating 100 m sections. Each section is a **single-storey city**
   for about 610 people, wrapped round the floor: the top-down plan
   (`plan/city-plan.html`, made by `plan/make_city.py`) is a strip 1,407 m
   around x 100 m across, six neighbourhoods of row houses with courtyards,
   neighbourhood centres and utility halls, parks (31 % green), allotments,
   a promenade with a tree lawn all the way round, lift plazas where the
   spokes come down, 740 trees. No stacked storeys, so light reaches every
   street and garden.
   - **Roof: a glass barrel vault** per section, 100 m wide and 30 m high
     (radius 56.7 m), running all the way round and coming down to the floor
     at the section edges. Air pulls on it with 3.2 MN per metre, carried by
     carbon ribs every 4 m and a cable net; the glass is 1 x 2 m panes of
     26 mm laminated glass, each in its own frame (mullion and gaskets) on
     the net, visible from outside and from the street. (2 x 4 m panes would
     need about 52 mm glass and twice the glass mass.) 2.8 million m3 and
     1,920 t of air per section; filling the whole drum would take about
     10,600 t.
   - **Light**: glass stops almost no cosmic radiation, so the long-term
     plan is about 4.5 t per m2 of water over the vault and under the floor
     (not built yet); then sunlight comes in by mirrors. The view lights the
     city from a light line along the hub, standing in for that mirror light,
     with a soft sky glow on walls and trees.
   - **Mass and launches** per section: about 45,500 t (structure 26,600 t,
     of it glass vault 13,500 t; houses, halls and paving 10,700 t; growing
     medium 8,000 t; trees 220 t) and 642 launches: each part type packs on
     its own (90 t, and only as many as fit the bay: 5 flat-packed houses,
     24 vault panels, 60 tree crates).
   - **Walk** (button, or F): first person on the city floor at 1.7 m eye
     height, turning with the drum, so the street curves up ahead and the
     far side of the city hangs overhead through the glass. W/A/S/D or the
     arrow keys walk (Shift runs), click to capture the mouse and look
     round, or drag; Escape stops. Houses, halls, lift shafts and tree trunks
     block the way. The screen reader hears where you are, e.g. "Park 2,
     neighbourhood 2".
   - Sections 1/2/4 buttons; Ride along stands you on the promenade.
     **Construction** plays the whole build: Starships parked at ten berths
     off the open ends, each arriving alone from its own launch window, 20
     assembly tugs (two per berth) flying every part into place - hub, lift
     shafts, the floor ring by ring, paving, growing medium (laid dry), halls,
     houses, the glass vault from the edges up to the crown - then tree crates
     into the hub, pressurising (the mirror light comes on), a 24 h spin-up,
     and four days of planting trees and sowing lawns. One section: about
     day 810 with Florida's one launch a day, about day 70 with Starbase
     Louisiana added (2029+); about 55 minutes to watch at 3000x
     (Florida). They do not all arrive at once: only about one launch per
     pad per day can reach the station's orbit plane.

**Construction** (either design, or add `/build` to the address, e.g.
`#ring/build`) plays the assembly, planned in real seconds with simple physics
and played back with the same Speed control as the orbit (1x, 60x, 600x,
3000x; construction starts at 3000x). Pause or Space freezes everything:

- **where and when Starships launch** (`station/launch.json`): only Florida
  (LC-39A, SLC-37, north-east over the Atlantic) can reach the station's
  51.6 degree orbit. Starbase Texas cannot: that azimuth (~45 degrees) would
  fly over the US Gulf coast. A pad passes under the orbit plane once a day,
  and the plane drifts back ~5 degrees a day (J2), so the window comes ~24
  min earlier each day; launching minutes late costs a dogleg of ~130-170 m/s
  per 5 min. So Florida gives **one launch a day** into the station's plane,
  minus ~20 % weather scrubs (seeded, the same every replay)
- **From: + Louisiana (2029+)**: Starbase Louisiana (Pecan Island, ~29.6 N,
  announced 2026-08-25, 5 complexes x 2 pads, first launch planned 2029)
  reaches the plane on the descending pass, south-east over the Gulf. Ten
  pads launching a minute apart (up to ~120 m/s of dogleg each) give about
  10 a day plus Florida's one. The 30 a day talked about for Louisiana is
  possible to many orbits, but not into one station plane: the other 20
  would need two more planes (other stations or depots) or a dogleg costing
  hundreds of m/s each
- each Starship is inserted at ~220 km about 9 minutes after liftoff and
  phases up from behind: a lower orbit is faster, so it catches up by ~4
  degrees per orbit; 3 h to ~1.5 days depending on where the station was
  at launch (the label tells the story: pad, liftoff time in UTC, hours of
  phasing). A ship that arrives while the station is busy holds 2 km out
- what you see is the last 2 km: a Clohessy-Wiltshire arc up from behind
  and below, a braking burn and hold 250 m out, 10 cm/s to 30 m, a hold,
  5 cm/s to contact. Leaving, it backs out 30 m, makes a small retrograde
  burn and drops below and away; it lands back at its pad at a later window
- a **Starship propellant** bar (rocket equation, RVac Isp 380 s): about
  70 t at orbit insertion, 55 t kept for deorbit margin and landing.
  Assumed, as V3 figures are not published: ~150 t dry, 35 t landing reserve
- **drag**: the station sinks by sqrt(mu a) x rho x Cd x A/m (Cd 2.2,
  rho 2.5e-12 kg/m3 at 400 km; 1e-12 to 1e-11 as the Sun varies): about
  30-50 m/day. The altitude is in the label; a docked Starship reboosts the
  station when it is below 398 km, and its propellant is counted in the cost
- each Starship docks at the hub's lower port; the first one parks and the
  hub flies itself out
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
- launches take every window, every third or every seventh (Launch every
  day / 3 days / week); with weather, design 3 completes on about day 40
  from Florida (day 19 with Louisiana), design 2 on about day 45 (day 25);
  each wait plays as a short hold and the calendar jumps ahead

About 105 hours of active work (design 2). The slider scrubs
both ways; the label shows launch, phase, mission time and tug propellant.

**Costs** (`station/costs.json`, sources and reasoning inside): the data
panel shows a cost breakdown with two scenarios, *Stated goals* (e.g. Musk's
"under $10M per Starship flight", Vast's sub-$5M hull) and *Cheap &
abundant* (design to cost for cheap, frequent launches: $20M flights, steel
mass-produced modules, fix in orbit) and *Realistic
near-term* ($90M per flight, the first confirmed commercial Starship price;
analysts put current flights at $82-98M; traditional-vendor module costs).
Starship fuel is counted as one third of each launch's transport cost (Rasmus's
rule). Physically a V3 stack burns more than 5,000 t of methalox, about $1M
at bulk prices, so the rule overstates fuel and understates the vehicle; it
only splits the launch price and does not change any total. The data panel
shows both. During
construction a "Spent so far" bar starts at the start price (the tug plus the
hub's launch) and adds each launch, its payload, tug refuels and the spin-up
propellant as they happen, plus drag reboosts. Realistic totals: about
$7.9 B (design 3), $8.8 B (design 2); cheap & abundant: about $2.2 B / $2.4 B; stated goals: about $1 B.

**Long-term cost** (`station/costs.json`, `operations`, sources and basis
inside): below the build cost the data panel shows a year of running the
station, per scenario: resupply flights (about 2 t per person-year from
NASA's life support baseline: 2.39 kg of packaged food a day, water and air
make-up, provisions, small spares; plus 0.5 % of the hardware mass in
spares; the drum grows a third of its food; crews rotate every 6 months on
the rings, every 2 years on the drum, 40 seats per Starship), the supplies
themselves, reboost propellant from the drag model (quiet to active Sun),
maintenance (1-3 % of hardware value a year; the ISS costs $3-4 B a year),
ground operations, insurance (0.5-1 %), a mid-life refit of life support,
power and avionics at year 15 (40 % of hardware value), and the totals over
10 and 30 years and per person-year. Crews assumed: 4 in the single module,
4 per ring module (96), 610 per drum section (`station/city.json`).

| Per year | Stated goals | Cheap & abundant | Realistic |
|---|---|---|---|
| Single module (4 people) | $41 M | $82 M | $342 M |
| Ring, corner nodes (96) | $90 M | $209 M | $931 M |
| Ring, tilted ports (96) | $89 M | $204 M | $904 M |
| Drum, 1 section (610) | $357 M | $1.14 B | $8.02 B |

Over 30 years (realistic): module $10.6 B, rings $37-39 B, drum section
$511 B; per person-year $89 M, $13-14 M and $28 M. The drum section's build
cost (realistic $210 B, stated goals $16 B) counts the structure at $/kg, the
city (houses, halls, paving) at its own $/kg, soil and trees as bulk goods,
and its 20 assembly tugs.

In the page: drag to orbit, scroll or pinch to zoom, arrow keys also work.
**Cutaway** opens the hull to show the empty interior, **Starship bay fit**
overlays the 8 m payload envelope.
