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
   28 launches, ~1,111 t, about 102 hours of assembly. (Design 2 is kept as
   the earlier version; git tag `v2-ring-with-nodes`.)
4. **Gravity drum** (`station/drum.json`, city in `station/city.json`) - the
   long-term, larger shape: a 448 m drum spinning at 2 rpm for 1.0 g, built
   from repeating 100 m sections, each a **single-storey town** wrapped round
   the floor (plan: `plan/city-plan.html`). Sections 1/2/4.
   - **Roof: a glass barrel vault** per section, 100 m wide and 30 m high
     (radius 56.7 m), coming down to the floor at the section edges. It is an
     inflated tension structure: the air pushes the glass outward with
     56.5 kPa, spin gravity pulls on it with only about 1 kPa, so it needs no
     ribs. **Panes 2.5 x 16 m**, 50 mm laminated, chemically strengthened
     glass, cold-bent to the arch, long side along the arch: both long edges
     sit on main cables 2.5 m apart (3.2 MN per metre round the drum), cross
     joints only every 16 m. Why 2.5 m and not 3.2-4 m: a long pane is
     governed by its short span (sigma = 0.75 p b^2 / t^2), so 2.5 m keeps
     50 mm and 125 kg/m2 like the old 4 x 4 m panes, while 3.2 m would need
     66 mm (32 % more glass). Float lines make 3.21 m wide sheets and
     oversize laminating lines go to about 3.2-3.6 x 18-20 m, so 2.5 x 16 m
     is ordinary jumbo stock; 7 panes stack flat in one Starship bay.
   - **Light is sunlight**, straight through the glass, no mirrors (see "The
     drums' orbit" below). Glass stops almost no cosmic radiation, so the
     drums carry a 5 m water-equivalent shield over the vault (between two
     glass skins: water is clear) and under the floor (see "The water shield"
     below).
   - **Glass floor viewpoint**: one 8 x 16.7 m hull panel in a park of the
     first section is glass on steel beams, the floor layers shown round its
     edge.
   - **Mass, launches, cost** (one section, with the shield): about 1.50 Mt
     (water 1.39 Mt), 37,963 launches at 40 t, $3.8 T realistic; 130 years from
     Florida alone, 11.8 with Louisiana, 2.6 with the assumed 18 m Starship at
     10 a day (`docs/shield-power-2026-12-13.md`). The parts drawn in 3D weigh
     about 64,600 t (1,901 launches).
5. **Gravity drum, 1 rpm** (`station/drum5.json`, city `station/city5.json`,
   plan `plan/city-plan5.html`, numbers from `plan/drum5_numbers.py`) - larger
   and slower: **0.75 g at one turn a minute** (below what almost anyone
   notices): r = 0.75 g / w^2 = **671 m**, 1,342 m across, the floor moving
   at 70 m/s. Opens with 2 sections (1 or 2).
   - **One glass vault over the whole drum**, as wide as the drum is long:
     200 m and 100 m high for two sections (a half circle has the smallest
     radius for its span, so the least cable tension: p r = 56.5 kPa x 100 m
     = 5.65 MN per metre; an arch only 60 m high over 200 m would pull
     6.4 MN/m). It meets the floor only at the two ends, so the town runs on
     across the section joint; add a section and the arch widens with it
     (300 m and 8.5 MN/m for three). The glass per m2 of floor is the same for
     any half circle (157 m of arch per 100 m of drum), but the air grows with
     the span squared: about 41,900 t for two sections. Same 2.5 x 16 m panes.
   - **Hull**: the floor holds the air pressure round the drum (p r) and spin
     gravity on the city and the vault (q g r, q = 384 kg/m2): 39.8 MN per
     metre, 8.1 cm of carbon composite at 500 MPa, 194 kg/m2 with stiffeners.
     Shaping the floor as a shallow arch across the drum, so floor and vault
     make one closed tube, would cut the pressure part (a later optimisation).
   - **No hub, no spokes.** The rim holds itself in hoop tension, so nothing
     inside is needed for strength. Ships dock on the **outside of the rim**
     instead (button **Ship visit**): a Starship waits at rest beside the drum,
     burns to the rim's speed (w r = 71 m/s at the cradle, 6 m outside the
     hull) and coasts on a straight line that just touches the circle the
     cradles run on. At the touching point ship and cradle move exactly alike;
     a moment later the gap opens as x^2 / 2r (3.7 m after one second), so the
     catch is a fly-by grab: damped arms take hold within half a second and
     swing the ship into the spin over a few seconds. From then on the cradle
     holds it inward with 0.75 g: 1.1 MN for 150 t, 1.9 MN for a 260 t ship
     arriving with cargo and propellant. A miss is safe: a straight line that
     touches the outside of a circle never meets it again (from the inside it
     would cut the rim, so never inside). Leaving: let go, fly straight off
     along the tangent, burn 71 m/s to stop. About 142 m/s per visit: 4.9 t of
     propellant to match speed with 260 t, 4.1 t to stop afterwards (Raptor
     Vacuum, Isp 380 s). Six cradles round the rim at the drum's middle, each
     with a 300 t water ballast tank: when a ship is caught, pumps move 130 t
     of water to the opposite tank (about 10 minutes), which balances the
     260 t. Until then the drum's centre of mass shifts only about 0.4 m.
     People and cargo come up through hatches into the service lanes.
     Things to know: the catch needs timing to a fraction of a second and
     arms rated for about 2 MN; a Starship lying sideways in 0.75 g needs a
     cradle along its whole length and nearly empty tanks (it is built for
     loads along its axis); a misjudged grab is a safe miss, not a collision.
   - **City**: 4,216 m around x 100 m per section, 18 neighbourhoods; the
     six kinds of centre and plant room shift from section to section.
   - **Build**: with no hub, the drum is assembled before it spins, from
     Starships parked off the open ends as in design 4; once it turns, ships
     come to the rim cradles. Two sections, with the shield: about 10.32 Mt
     (water 9.38 Mt), 263,335 launches at 40 t, $27.7 T realistic ($17.1 T
     with the assumed 18 m Starship); 82 years with Louisiana, 901 from Florida
     alone, 18 with 18 m ships at 10 a day. The parts drawn in 3D (about
     532,800 t, 16,383 launches) fly first; the shield follows as bulk cargo,
     played compressed in the construction view.

**The water shield** (both drums, `shield` and `sized` in `station/drum.json`
and `drum5.json`; decided 2026-12-12): 5 m of water equivalent against
radiation, always on, clear water between two glass skins over the vault and in
tanks under the floor, and a solar collar square to the axis at the sunward end
instead of reactors. Mass, hull, launches, cost, build time, dose, debris,
power and heat are counted (`sim/shield_power.py`, `docs/shield-power-2026-12-13.md`):

- **Sizing**: the shell model of `sim/cradle.py` with the glass, hull and town
  counted toward the 5 m (4.4-4.6 m of water under the floor, 4.7 m in the
  vault) and hoop carbon at 800 MPa. Design 5 (two sections): 10.32 Mt, of it
  9.38 Mt of water and 753 kt of structure (joints included).
- **Dose**: about 6 mSv a year (3-12) behind 5 m in the dawn-dusk orbit, two to
  three times Earth's natural 2.4; an Earth-like dose there would need about
  6.4 m. An equatorial orbit near 500 km would need about 2.9 m for the same.
- **Debris**: the outer panes take the hits; from about 3 mm a pane cracks and
  is replaced (design 5: about 120 a year, 619 t of spares), and a 1 cm hit
  holes one about 12 times a year, stopped by the water behind it.
- **Power and heat** (design 5): 37 MW for the town and the farm section's
  lamps, a 32 m wide collar, 14 MWh of batteries for the eclipse season; 128 MW
  of heat out through pumped loops in the floor water to the tanks' outer skin,
  which can shed 224 MW.
- **Daylight**: the drums' floor gets about 22-80 W/m² through the water, so
  they are dim; the torus gets 290-340.

In the picture:

- **One optical model for every view** (`waterPass` in `src/app.js`): the
  scene is drawn into a target with its depth, then one pass over the picture
  rebuilds each pixel's ray from the camera and the depth and follows it
  through the water layers. The layers are data (`shield.layers`): solids of
  revolution round the drum's axis, an `arch` (the vault's water between its
  two skins, above the floor) and a `band` (the tanks under the floor); a round
  habitat tube would be a `tube`. The ray meets each surface exactly (an arch's
  skins are tori: a quartic, polished with Newton; the tanks are cylinders and
  planes), so one layer, two layers (the far side of the town), grazing views,
  the view from outside, the Sun, the Earth and the view down through the glass
  floor all come out of the same lines, with no special cases.
- **Colour**: pure water absorbs red. Per metre it takes 0.26 of the red, 0.05
  of the green and 0.012 of the blue (pure-water absorption averaged over each
  screen colour), over the path the refracted ray really takes in the water:
  square through a layer 27 % of the red, 78 % of the green and 94 % of the
  blue are left, and the path is never longer than about 7.6 m, because inside
  the water the ray is at most 48.8 degrees from square. The sunlight in the
  town is the same function run on the CPU from points over the floor toward
  the Sun, so the town is dimmer and aqua (about a fifth of the red): that is
  what the shield does, and the picture does not correct for it.
- **Bending and reflection**: refraction at every surface (water 1.33, glass
  1.5; total internal reflection where it happens). The skins are nearly
  parallel, so the view through them is only shifted and slightly bent, not
  warped. Reflection follows Fresnel's formulas at the two interfaces of each
  skin and grows steeply only in the last 15 to 20 degrees; what a skin mirrors
  is the cube picture of the surroundings (64 pixels a side, itself seen
  through the water), with a glint of the Sun. The Sun stays blinding: a white
  disc with an aqua glare.
- **Cables**: 109 mm cables 2.5 m apart along each skin's panes (4.4 % of the
  view) and a 60 mm joint every 16 m, drawn by the same pass where the ray
  crosses a skin, with the share of the pixel they cover worked out from their
  true width and the pixel's footprint on the skin (wider at a slant), so far
  away they are a faint even veil. From the town they are dark against the
  sky (lit only by light bounced off the town); from outside, sunlit. During
  construction the panes are drawn as before, without water.
- **Checks**: `tools/test_page.py` compares the shader and its CPU twin with
  `tools/water_ref.py`, an independent tracer (exact quartic roots with numpy)
  for seven rays: up through both vaults, out through one, the vault's foot, a
  grazing chord, edge-on from outside, skew through two layers, down through
  the tanks. They agree within 0.0002. The edges of the picture are smoothed
  by the pass (FXAA): a multisampled half-float target cost this laptop 5 ms a
  frame walking.
- **Floor**: every hull panel carries a 5 m water tank, so the hull's outer
  face is 5 m further out; the glass floor viewpoint looks down through the
  water and a second pane.
- **Solar panels**: a band 30 m wide on the rim at the end that faces the Sun,
  flaring 30 degrees toward the Sun, so it takes the Sun all year and is seen
  from the side too (about 130,000 m2 for about 30 MW on design 5, a first
  estimate). No mirrors.
- **From outside** the vault mirrors black space or the Earth, more the lower
  the angle, and shows the lit town through the water where you look more
  steeply. The catch berths are painted like the hull and cast no shadow: the
  Sun skims the hull and the shadow map smeared them into streaks.
- **Construction**: tanks come with the hull panels; the second skin follows
  the first; the water is pumped in while the air goes in, and the panels are
  hung in those hours. These are not launches yet.

**The procedural city** (`plan/make_city.py`, both drums): every section
has its own town, generated from fixed seeds, so it is the same on every load:

- **Terrain**: gentle hills, at most 3.2 m of relief and never steeper than
  1:28, so every street is step-free; built up from the floor deck with
  lightweight fill (EPS geofoam, about 30 kg/m3).
- **Streets**: a promenade that meanders round the whole drum (two paths and
  a tree lawn), green lanes with winding footpaths between neighbourhoods,
  avenues where lifts land (design 4) or winding cross streets, housing on
  its own curving streets or back to back facing the outer streets,
  footpaths across the blocks.
- **Each neighbourhood arranged differently**: housing, a park, a utility
  block, the centre (market and shopping street, school, clinic, library,
  preschool, workshops), a square with a corner shop and cafe, allotments.
- **Every house drawn**: footprint (a third are L-shaped), wall height
  3.1-3.8 m, gable, hip, mono-pitch or flat roof and its pitch, one of four
  front door and window layouts and two garden sides, render, timber
  cladding or brick, wall and roof colours; a hedge or a fence at the front.
- **Parks**: winding paths, ponds, low hills, clustered trees of three kinds
  (round broadleaf, conifer, columnar) in many sizes, bushes near the edges,
  benches.
- **Level changes**: plazas sunk 0.8 m with six steps and a 1:12 ramp,
  allotments on terraces 0.5 m apart with retaining walls and steps,
  railings where a drop is 0.5 m or more.
- **Land use** is steered toward the targets and printed by the generator;
  design 4 (1 section, the plan page): housing 38 %, green 20 %, streets and
  paths 24 %, food 6 %, centres 5 %, utilities 6 %; about 580 people per
  section, 243 m2 per person, living floor 42 m2, green 49 m2, shops 1.4 m2
  per person (the real figures it aims for are listed on the plan page).
  Design 5: about 1,760 people per section, 240 m2 per person.

**Walking** (button Walk, or F): first person, eyes at 1.65 m, 62 degree
view, always real time. W/A/S/D or arrows walk at 1.35 m/s (about 1.9 steps
a second), Shift jogs at 3.8 m/s; it takes about 1.2 s to reach full speed
and about 0.6 s to stop. The head bobs a little in step, more when jogging
(B turns it off). Space jumps at 2.4 m/s: about 0.29 m in 1 g, 0.39 m in
0.75 g; you keep your speed and cannot steer in the air, and the Coriolis
effect nudges you spinward. You follow the terrain, climb stairs and ramps,
and are stopped by walls, ledges over 0.35 m, buildings, trunks and water.
Mouse look 0.1 degree per pixel. Inside the air a faint haze fades the town
as it curves up and away, far glass and cables fade out, shadows are soft
near you, street lamps come on in Earth's shadow, and the trees sway in a
light breeze. The screen reader says where you are ("Park 3, neighbourhood
5, on steps").

**Residents** (designs 4, 5 and 6, while walking): about a quarter of the
population is out of doors, at the town's own density, in a window 220 m
each way round the walker (shown within 200 m): about 45 people in design 4,
92 in design 5 and up to 170 in design 6. They walk at 1.25-1.5 m/s on the
same free ground the walker has, prefer paths, squares and centres, climb
only what a person climbs, keep about 0.75 m from each other and from you,
stop to stand, sit on benches (and at design 6's cafe tables, on stools),
children play in the parks; on design 6 some stroll on the terraces' roof
gardens, and in the eclipse season most go indoors. The figures are one
instanced mesh whose stride is in the vertex shader; their places go to the
graphics card as a small float texture each frame (updating instanced
vertex buffers every frame cost about 6 ms a frame on ANGLE/Direct3D 11).
**Ponds** ripple in the breeze and mirror the sky and the town; the larger
ones have a fountain. Design 6's ponds are dug into its sloping floor: the
water stands 0.45 m above the floor on the lower side, behind a stone kerb,
and meets the rising bank.

**Level of detail** per neighbourhood: near the camera (within about
260-330 m) everything is drawn in full; farther away a neighbourhood is a
ground strip following the terrain with a top-down texture of its land use,
merged blocks for the buildings and, at middle distance, merged tree clumps;
far away only ground and blocks, casting no shadows. Each neighbourhood
switches with a margin so it does not flicker. During construction every
part is drawn.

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
  (design 5, any length up to two sections), 19 days (design 4, one section) or 38 days (four sections), much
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
- **drag**: the station sinks by sqrt(mu a) x rho x Cd x A/m (Cd 2.2),
  worked out for **what is built so far**, not the finished station: each
  part adds its area facing the flight and its mass as it arrives (a ring
  part its mean projected area, a drum's floor hoop side on as its panels go
  up, the torus's hull round the ring), and a docked Starship adds its own
  while it stays. A half-built station is light for its size, so it sinks
  faster: the ring's hub alone with a ship docked about 120 m/day at 400 km,
  design 5's first floor panels about 4 m/day at 700 km against 0.07-0.2
  m/day finished. The air follows an **11-year solar cycle** over the mission
  calendar (`station/launch.json`, `build_physics`): log-symmetric between
  the orbit's quiet and active density (1e-12 to 1e-11 kg/m3 at 400 km, 1e-14
  to 3e-13 at 700 km), maxima at 2025 and 2036, so a 4-year or 56-year build
  sees the real swings. The altitude and today's sink rate are in the label;
  a docked Starship reboosts the station when it is below 398 km (698 km),
  and its propellant is counted in the cost
- **build propellant for the drums and the torus** (`build_physics`, shown
  under Cost and in the label as it is spent, its launches in the launch
  count): spin-up of everything the finished station carries, air included
  (I / R^2 x (exp(w R / ve) - 1), rim thrusters at Isp 310 s): about 960 t
  (design 4), 12,700 t (design 5), 27,400 t (design 6); the assembly tugs,
  per part from its berth and back (start and stop, the Coriolis term of a
  straight line through the orbit's rotating frame, holding against the tide
  on the way and while berthing): about 150 t, 2,500 t and 2,100 t. That is
  36, 387 and 150 more launches (2 %, 2.4 %, 1.3 %); design 6 about $48 B
  more, realistic
- **berths on trusses**: a Starship parked beside an unspun station is in a
  slightly different orbit and would have to thrust against the tide all the
  time it is parked: 130-330 kg an hour for a loaded V3 off the drums, about
  a tonne an hour for the 18 m ship off the torus, some 16,000 t over design
  5's build (16,770 visits of about 3 hours). A 30 t truss per berth (300 t, an estimate) holds a ship for
  nothing, so the drums' ten berths are on short trusses from the floor's end
  ring and the torus's beside the tube's flank. A ship waiting 2 km behind
  (same orbit, other phase) needs no thrust
- **joints** (`sim/joints.py`, `station/joints.json`, `docs/joints-2026-12-13.md`):
  no welding or curing in orbit, every joint one a robot can make, test and
  undo.
  - **Modules** berth with their IDSS ports: soft capture, then 12
    hard-capture hooks, 20 minutes with the tug holding, then a 2-hour
    vestibule leak check.
  - **Hull panels of the drums and the torus**: the seams that carry the hoop
    load (40 MN/m in design 4, 86 MN/m in design 5) are pin-loaded fibre
    loops. Each edge is a hinge of carbon knuckles and a titanium pin is
    pushed through, because bolts would reach only about half the laminate's
    strength. The seams across are bolted, and a gasketed cover strip seals
    the air side.
  - **Glass panes** sit on silicone gaskets under clamp plates. The **water**
    is in bladders made on the ground (clear ETFE in the vault, polyethylene
    in the floor). The **cables** end in potted sockets on pins; trusses and
    berths use motorised latch bolts.
  - **What it adds**:

    | Design | Joint mass | Share of structure | Launches added |
    |---|---|---|---|
    | 4 | 2.6 kt | 3.5 % | 67 |
    | 5 | 32 kt | 4.4 % | 819 |
    | 6 | 6.6 kt | 7 % | 33 |

  - **In the playback** the tug clamps a part and leaves. A crawler robot (an
    amber point) runs along the seam, pinning and bolting, and the seam turns
    green for its 30-minute leak test under a hood. Design 6 shows an amber
    joining ring and a green test ring round the tube behind the placing
    front.
  - **Build order**: the drums and the torus are **spun up before the air
    goes in**, because pressurised unspun, the floor's ends are overloaded
    (structural simulation). The water fills its bladders as it arrives;
    then comes spin-up, a 24-hour whole-hull leak test at a tenth of cabin
    pressure, then the air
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

About 150 hours of active work (design 2), 102 (design 3), with the IDSS berthing times. The slider scrubs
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
4 per ring module (96), about 580 per design 4 section (`station/city.json`), about
1,760 per design 5 section (`station/city5.json`). The drums' resupply flights carry
43 t each (their orbit).

| Per year | Stated goals | Cheap & abundant | Realistic |
|---|---|---|---|
| Single module (4 people) | $41 M | $82 M | $342 M |
| Ring, corner nodes (96) | $90 M | $209 M | $931 M |
| Ring, tilted ports (96) | $89 M | $204 M | $904 M |
| Drum, 1 section (580) | $566 M | $1.67 B | $11.17 B |
| Drum 1 rpm, 2 sections (3,520) | $4.05 B | $13.08 B | $95.60 B |

(These yearly figures for the drums predate the shield; with it, maintenance and insurance scale with a much larger
hardware value, and the page shows them live.)

Over 30 years (realistic): module $10.6 B, rings $37-39 B, a design 4 section
$775 B, design 5 (two sections) $6.93 T; per person-year $89 M, $13-14 M,
$45 M and $66 M. A drum's build cost counts the structure at $/kg, the city
(houses, halls, paving, walls, terrain fill) at its own $/kg, soil and trees
as bulk goods, and its 20 assembly tugs:

| Build (realistic / cheap / stated goals) | Mass | Launches | Cost | Built by (Florida / with Louisiana) |
|---|---|---|---|---|
| Design 4, 1 section, with the shield | 1.50 Mt | 37,963 | $3.84 T / $0.83 T / $0.41 T | 130 years / 11.8 years |
| Design 5, 2 sections, with the shield | 10.32 Mt | 263,335 | $27.68 T / $5.91 T / $2.87 T | 901 years / 82 years |

(Before the shield the drums were 64,600 t and 532,800 t; the table above is from
`sim/shield_power.py` and counts spin-up, a year of spare panes and the joints, before the
tug propellant and berth trusses the page adds.)

With the shield the water is 91 % of design 5's mass; of the parts drawn in 3D
the garden city (growing medium at 150 kg/m2 plus terrain fill) is a fifth, the
glass vault almost a third and the hull floor most of the rest.

In the page: drag to orbit, scroll or pinch to zoom, arrow keys also work.
**Cutaway** opens the hull to show the empty interior, **Starship bay fit**
overlays the 8 m payload envelope.
