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
to the address to skip it; `#ring2` for design 3, `#drum`, `#drum5`):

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
   from repeating 100 m sections. Each section is a **single-storey town**
   for about 690 people, wrapped round the floor: the top-down plan
   (`plan/city-plan.html`, made by `plan/make_city.py`) is a strip 1,407 m
   around x 100 m across, six neighbourhoods, 379 houses in four street
   styles (terraces, row houses, semi-detached, detached) with courtyards
   and gardens, neighbourhood centres and utility halls, a corner shop and
   cafe on every square, a small shopping street, parks, allotments, a
   promenade with a tree lawn all the way round, lift plazas where the
   spokes come down, 566 trees. Housing 41 % of the land, green 20 %,
   streets and paths 22 %. No stacked storeys, so sunlight reaches every
   street and garden.
   - **Sized from real towns**: the population is the homes' floor area
     divided by 42 m2 of living floor per person (the Swedish average; EU
     about 40), and the plan lists space per person against cited figures:
     shops 1.2 m2 (Europe 1.2-1.8, US 2-2.5), schools 1.7 m2, green 41 m2
     (WHO: at least 9, ideally about 50), streets 22 % of the land (walkable
     cities 20-30 %).
   - **Roof: a glass barrel vault** per section, 100 m wide and 30 m high
     (radius 56.7 m), running all the way round and coming down to the floor
     at the section edges. It is an inflated tension structure: the air
     pushes the glass outward with 56.5 kPa, while spin gravity pulls on it
     with only about 1 kPa, so it needs no ribs. Main cables every 8 m run
     across the arch (3.2 MN per metre, about 26 MN each: 15 cm of carbon or
     aramid), and the glass is 4 x 4 m panes of 50 mm laminated, chemically
     strengthened glass in slim frames with gaskets, visible from outside
     and from the street. (1 x 2 m panes would be 26 mm and half the glass
     mass, but a dense grid.) 2.8 million m3 and 1,920 t of air per section;
     filling the whole drum would take about 10,600 t.
   - **Light is sunlight**, straight through the glass, no mirrors: the
     view lights the city only with the Sun, so the drum's own floor, its
     far side and the hub shade the streets as the drum turns and the Sun
     moves round the orbit, and in Earth's shadow it is night (orbital
     sunset and sunrise included). Light bounced off the sunlit drum fills
     the shade. While walking, the shadows sharpen around you: the cables
     and the pane frames cast thin lines. Glass stops almost no cosmic
     radiation; about 4.5 t per m2 is needed later, over the vault as water
     held between two glass skins (water is clear, so the sunlight still
     comes in) and under the floor.
   - **Orbit: dawn-dusk sun-synchronous**, 700 km, 98.16 degrees (both
     drums; see "The drums' orbit" below). The open ends face along the
     axis, 8 to 32 degrees from the Sun, so the light comes in low through
     the open end facing the Sun.
   - **Glass floor viewpoint**: in the first neighbourhood's park one 8 x
     16.7 m hull panel is glass on steel beams; you look straight down into
     space and see the Earth go by once every turn, with the layers (25 cm
     growing medium, deck, hull) shown round its edge.
   - **Mass and launches** per section: about 51,500 t (structure 34,300 t, of it the glass
     vault 21,200 t; houses, halls and paving 11,400 t; growing medium
     5,600 t; trees 170 t) and 1,463
     launches to the sun-synchronous orbit: each part type packs on its own (40 t,
     and only as many as fit the bay: 5 flat-packed houses, 6 vault panels, 60
     tree crates). (713 launches at 90 t when it flew at 400 km.)
   - **Walk** (button, or F): first person on the city floor, eyes at
     1.65 m, strictly real time (the speed control is held at 1x, the drum
     turns at exactly 2 rpm, so the sky sweeps 12 degrees a second through
     the glass), a 70 degree field of view. W/A/S/D or the arrow keys walk
     at 1.4 m/s, Shift runs at 4.5 m/s, Space jumps (about 35 cm in 1 g;
     the Coriolis effect lands you about 5 cm ahead in the spin direction),
     click to capture the mouse and look round, or drag; Escape stops. The
     street curves up ahead and the far side of the town hangs overhead.
     Houses, halls, lift shafts and tree trunks block the way. Doors are
     2.1 m, rooms 2.7 m high, walls 3.6 m outside. The screen reader hears
     where you are, e.g. "Park 2, neighbourhood 2", and a description on
     the glass floor.
   - Sections 1/2/4 buttons; Ride along stands you on the promenade.
     **Construction** plays the whole build: Starships parked at ten berths
     off the open ends, each arriving alone from its own launch window, 20
     assembly tugs (two per berth) flying every part into place - hub, lift
     shafts, the floor ring by ring with the glass floor panel, paving,
     growing medium (laid dry), halls, houses, the glass vault from the
     edges up to the crown - then tree crates into the hub, pressurising, a
     24 h spin-up, and four days of planting trees and sowing lawns. One
     section: about day 1,860 with Florida's one launch a day, about day 170
     with Starbase Louisiana added (2029+). They do not all arrive at once:
     only about one launch per pad per day can reach the station's orbit
     plane. About 10 minutes to watch at 30000x with Florida only, 2.5 minutes
     with Louisiana.
5. **Gravity drum, 1 rpm** (`station/drum5.json`, city in
   `station/city5.json`, plan `plan/city-plan5.html`) - the same idea, larger
   and slower: 1,430 m across, one turn a minute (below what almost anyone
   notices) for 0.8 g at the floor (r = 0.8 g / w^2 = 715 m; the floor moves
   at 75 m/s). Sections 1 or 2.
   - **City**: 4,492 m around x 100 m: 18 neighbourhoods of 250 m (the six
     kinds of centre and plant room repeat three times), 1,205 single-storey
     houses, about 2,190 people per section, the same rules (42 m2 of living
     floor per person, shops, schools, parks, allotments, a promenade all the
     way round). Lift shafts on every third neighbourhood (6 per end wall), 707 m
     long; the other neighbourhoods have a square where the lift plaza would be.
   - **Vault**: a half circle, 50 m high: for a 100 m span that is the smallest
     radius, so the least pull on the cables (p x r = 56.5 kPa x 50 m = 2.8 MN
     per metre, against 3.2 for the 30 m vault). Not the lightest: the arch is
     157 m long instead of 122 m, 29 % more glass, and glass is most of the
     mass. 11,560 t of air per section.
   - **Hull**: the floor holds the air pressure round the drum (p r) and spin
     gravity on the city and the vault (q g r, q = 333 kg/m2): 42 MN per metre,
     8.6 cm of carbon composite at 500 MPa, 207 kg/m2 with stiffeners, three times
     design 4's. Shaping the floor as a shallow arch across the strip, so floor
     and vault make one closed tube, would cut the pressure part to about
     2.2 MN per metre (a later optimisation). No other internal structure is
     needed: the spinning rim holds itself in tension; the spokes are for lifts.
   - **Mass and launches** per section: about 252,500 t (structure 198,500 t, of it
     the glass vault 90,800 t; city 35,700 t; growing medium 17,800 t) and
     7,470 launches at 40 t (3,371 of them a single 30 t floor panel each).
   - **Cost** per section: build $1.72 T realistic, $320 B cheap and abundant,
     $138 B stated goals; running it $54.7 B, $7.5 B or $2.3 B a year.
   - **Build**: day 9,336 (25.6 years) with Florida's one launch a day,
     day 842 (2.3 years) with Louisiana. About 54 minutes to watch at 30000x
     (Florida) or 12 minutes (Louisiana).
   - Walk and construction work as in design 4; walking at 1 rpm the sky
     sweeps 6 degrees a second.

### The drums' orbit: dawn-dusk, sun-synchronous

Both drums fly in a dawn-dusk sun-synchronous orbit (`station/launch.json`,
`orbits.sso`, with the reasoning), the module and the rings stay at 400 km,
51.6 degrees. No mirrors anywhere.

- **700 km, 98.16 degrees** (cos i = -rho_dot / (1.5 n J2 (Re/a)^2)): J2 turns
  the plane 0.9856 degrees a day, as fast as the Sun moves, so the orbit flies
  along the line between day and night all year. Period 98.6 min.
- **Near-constant sunlight**: the Sun is 58 to 82 degrees from the orbit plane
  (sin(beta) = sin(i + declination): 81.8 at the equinoxes, 74.7 in December,
  58.4 at the June solstice). Earth only hides it below 64.3 degrees: from
  about 7 May to 6 August, up to 18.7 minutes per orbit. The page follows the
  date: the Sun's angle, and the short eclipses in that season.
- **The axis follows the Sun by itself**: a spinning drum keeps its axis fixed
  in space, and the axis lies along the orbit normal. Gravity gradient on the
  disc-like spinning drum makes the axis circle the orbit normal every 9 days
  (design 5), 19 days (design 4, one section) or 38 days (four sections), much
  faster than the plane turns (once a year), so the axis stays with the normal
  (an adiabatic invariant). Turning it with thrusters instead would cost
  thousands of tonnes of propellant a year.
- **What sunlight means inside**: light only gets in through the open end
  facing the Sun, 8 to 32 degrees off the axis, so it is always a low sun
  from that end, and each spot on the floor is in sun for half of every turn
  (the drum turns through the lit side). On average about 60 W/m2 on the floor
  at the equinoxes, about 110 in December and about 230 in June (Earth's ground:
  180-200 averaged over day and night): the city is dim most of the year.
  Without mirrors, more light needs the axis tilted further from the Sun
  (the light then crosses the drum and lands on the far floor), and that means
  fighting the gyroscope: a counter-rotating second drum. Night for the
  residents is blinds at home; the city itself has no night.
- **Launches**: the orbit is retrograde, so only southward launches reach it,
  on the descending pass, once a day per pad, at the same local time every
  day (the window period is exactly 24 h). Florida's polar corridor (south
  along the coast, a dogleg past Cuba; not yet approved for Starship) gives
  about 43 t; Starbase Louisiana (2029+), launching south over the Gulf, about
  51 t (rocket equation: the launch loses the Earth's rotation, +355 m/s, and
  climbs 300 km higher, +164 m/s). The drums pack 40 t per launch.
- **Drag** is 50 to 100 times weaker at 700 km (rho about 5e-14 kg/m3; 1e-14 to
  3e-13 as the Sun varies): well under a metre a day. **Radiation** is higher
  (closer to the inner belt, high latitudes), so the water shield matters more,
  and the 700-850 km band holds the most debris in low orbit (micrometeoroid
  and debris shielding, tracking).

**Construction** (any design, or add `/build` to the address, e.g.
`#ring/build`) plays the assembly, planned in real seconds with simple physics
and played back with the same Speed control as the orbit (1x, 60x, 600x,
3000x, 30000x; the page opens at 1x, real time, and construction starts at 3000x). Pause or Space freezes everything:

- **where and when Starships launch** (`station/launch.json`; for the drums see their orbit above): only Florida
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
4 per ring module (96), 690 per drum section (`station/city.json`), 2,190
per design 5 section (`station/city5.json`). The drums' resupply flights carry
43 t each (their orbit).

| Per year | Stated goals | Cheap & abundant | Realistic |
|---|---|---|---|
| Single module (4 people) | $41 M | $82 M | $342 M |
| Ring, corner nodes (96) | $90 M | $209 M | $931 M |
| Ring, tilted ports (96) | $89 M | $204 M | $904 M |
| Drum, 1 section (690) | $594 M | $1.72 B | $11.42 B |
| Drum 1 rpm, 1 section (2,190) | $2.34 B | $7.52 B | $54.70 B |

Over 30 years (realistic): module $10.6 B, rings $37-39 B, drum section
$743 B, design 5 section $3.78 T; per person-year $89 M, $13-14 M, $36 M and
$58 M. A drum's build cost (design 4: realistic $323 B, stated goals $27 B;
design 5: $1.72 T and $138 B) counts the structure at $/kg, the city (houses,
halls, paving) at its own $/kg, soil and trees as bulk goods, and its 20
assembly tugs.

In the page: drag to orbit, scroll or pinch to zoom, arrow keys also work.
**Cutaway** opens the hull to show the empty interior, **Starship bay fit**
overlays the 8 m payload envelope.
