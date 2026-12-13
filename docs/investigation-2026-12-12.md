# Investigation 2026-12-12: realism and performance

The day's starting notes, measured on `dist/station.html` as built 2026-12-10
(commit b3a93b7). Kept as a record; much of it is superseded:

- Section 1, shielding and power: by `shield-power-2026-12-13.md` (the "4.5 t per
  m2" and rough dose figures here are replaced by its dose model; the shield is now
  5 m water-equivalent, always on).
- Section 1, the picture: done since (photo textures, cascaded shadows,
  reflections, contact shading, the water pass, residents); see the README.
- Section 2, performance: the numbers are from before; the Walk freeze and
  start-up were fixed, and `tools/test_page.py` is now the measurement.
- Section 3, build phase: drag, solar cycle, spin-up and tug propellant and
  berths by the build physics in `station/launch.json` (`build_physics`) and the
  README; joints and build order by `joints-2026-12-13.md`; structure by
  `structure-2026-12-12.md` as corrected by `cradle-2026-12-12.md`.

## 1. Realism

### The physics and the numbers

1. **Radiation shielding is the big gap, and the note about it is about 100 times too low.**
   `station/drum5.json` says shielding is not included and would be "tens of thousands of tonnes per section".
   At the 4.5 t per m2 the same note gives: floor 4,216 m x 100 m = 421,600 m2, so 1.9 million tonnes under the floor;
   vault 157 m of arch x 4,216 m = 662,000 m2, so 3.0 million tonnes over it. About 4.9 million tonnes per section,
   against about 266,000 tonnes per section today. The hull is sized for 384 kg per m2 of load; 4.5 t per m2 is twelve
   times that, so the hull, the launch count and the cost all change. This is the one thing that decides whether
   design 5 is believable.
2. **No power or heat rejection for the drums.** The single module has body-mounted solar and radiators; the drum data
   has neither. A town of 3,520 people needs megawatts in and the same out as heat, and the glass vault is a greenhouse.
3. **Light.** The readme already says it: about 60 W per m2 on the floor at the equinoxes, a third of Earth's average.
   The 3D view shows full bright sunlight, so the picture is brighter than the numbers.
4. **Debris.** A glass vault in the 700 to 850 km band, the most crowded in low orbit. No shield, no pane replacement
   rate, no loss-of-pressure story in the model.
5. Smaller: the sideways Starship catch (flagged in the readme), no air circulation or humidity, no water cycle mass.

### The picture

1. **Photo textures are downloaded but not wired in.** `vendor/textures/` (22 CC0 maps from ambientCG, untracked) has a
   readme saying `build.py` inlines them as `TEX.<name>`, but `build.py` does not and `src/app.js` never uses `TEX`.
   Everything is still drawn with small canvas textures. Finishing this is the cheapest big step.
2. **Nothing reflects.** No environment map: glass, water and metal have no sky, Earth or Sun in them.
3. **Shadows stop 45 m from the walker** (one 2,048 px map). Beyond that the town is flat-lit. Cascaded shadows fix it.
4. **Shade is a flat glow** (`uBounce`), no ambient occlusion, so houses do not sit on the ground.
5. **Houses are boxes** with a 128 x 64 px facade per house: no window depth, eaves, porches or chimneys.
6. **The town is empty**: one person, nothing moves but the trees. Ponds are flat boxes.
7. No bloom or glare on the Sun and lamps; the haze is one fixed colour.

## 2. Performance

Headless Chromium, 1920 x 1080, pixel ratio 1, frame cap off, laptop integrated graphics (AMD Radeon 740M).

| Scene | Frames per second | Draw calls | Triangles |
|---|---|---|---|
| Design 5 overview | about 230 | 88 | 1.1 million |
| Design 5 walking | about 90 to 97 | 65 to 71 | 2.1 million |
| Design 5 construction | about 150 | 87 | small |
| Design 4 overview | about 355 | 33 | 0.2 million |
| Design 4 walking | about 108 to 134 | 47 | 0.7 to 0.9 million |
| Ring overview | about 185 | 22 | 0.65 million |

Start-up, design 5: first frame after 2.3 s, Earth finished baking 3.2 s after that. Memory 177 MB.

**Where the time goes.** Our own JavaScript per frame is tiny: walking and collision 0.05 ms, level of detail 0.01 ms.
Only construction playback is noticeable (2 ms per frame in `drumStateAt`). The rest is three.js and the graphics card.

**So Rust would not help.** Rust compiled to WebAssembly speeds up CPU work, and there is under a tenth of a
millisecond of it per frame to speed up. A native rewrite (Bevy, as in mars-flight) would mean redoing 4,000 lines
and the single-file page, for the same graphics card doing the same work.

**What would help:**

1. **A half-second freeze when Walk is pressed** (552 to 563 ms in one frame): 25 new shader programs are compiled
   because the shadow type switches to soft and fog turns on. Compile them at load.
2. **Start-up**: `cityLayout` is called 26,000 times and `drumSpecs` 4 times at load (0.75 s together, plus 0.7 s
   to build the drum); cache them. Bake the Earth at lower size first, or keep the last bake.
3. **Walking draws 2.1 million triangles**, twice the overview: near trees are 7 detailed blobs each and the whole
   vault is drawn. Simpler crowns past 100 m and culling by neighbourhood would halve it.
4. **Headroom is the point**: at 90 frames a second on integrated graphics there is room to spend on realism
   (cascaded shadows, reflections, ambient occlusion). Each of those costs frames, so do item 3 first.

Scripts and raw numbers: the session scratchpad (`measure.py`, `measure_out_uncapped.json`).

## 3. Realism of the build phase: drag, assembly, radiation

Read from `src/app.js` (launch and drag code from line 2835, drum planner from line 3470) and `station/launch.json`.
Figures marked "rough" are my own order-of-magnitude estimates, not from the model.

### Air drag

- **The formula is right** (altitude lost per second = sqrt(mu a) x rho x Cd x A/m, Cd 2.2) and reboost uses a proper
  Hohmann delta-v and the rocket equation.
- **But the whole build uses the finished station's area and mass** (`dragOfDesign` takes the finished design).
  A half-built structure is light for its size and sinks faster. For design 5 the finished drum loses about 0.25 m a
  day; a bare first floor hoop about 1.5 m a day, and about 9 m a day at solar maximum. Still small at 700 km, so
  the conclusion holds for the drums. For the rings at 400 km it matters more: the early hub and spokes sink
  several times faster than the 30 to 50 m a day shown.
- **Air density is one fixed number.** The Florida-only build of design 5 lasts 56 years, five solar cycles; density
  at 700 km swings 30 times between quiet and active Sun.
- Parts in transit and parked Starships have no drag of their own. Negligible at 700 km.

### Assembly

- **The two builds are not equally real.** The ring build is careful: Clohessy-Wiltshire transfers, slew times,
  tug propellant by the rocket equation, station-keeping cost. The drum build is a schedule only: tugs fly straight
  lines at 0.45 m/s with fixed handling times, no orbital mechanics and no propellant.
- **Not counted for the drums:**
  - Spin-up propellant. Bringing 532,800 t to 70 m/s at the rim costs about 10,000 t of propellant at Isp 380 s,
    about 250 extra launches (1.5 %). The cost model only adds spin-up propellant for the rings.
  - Tug propellant for 20 tugs over 5 to 56 years.
  - Holding the parked Starships in place. The berths are 200 m off the ends and 416 m off the axis, in free
    space. Nothing can hover there: a ship 416 m above the centre needs about 120 m/s a day to stay (rough),
    several tonnes of propellant a day. Ships stay only hours, so it is about a tonne per visit, but it should be
    counted, or the berths should be trusses on the structure.
- **Launch rate with no fleet behind it.** Ten Louisiana launches a day for five years assumes ships, boosters and
  turnaround without limit; only weather (20 %) is modelled. No launch failures, no damaged parts, no rework.
- **Pressurising in 6 hours** moves about 41,900 t of air; spin-up in 24 hours. Both are placeholders.
- The structure is unspun and unpressurised for the whole build, so nothing holds its shape but the joints. Not
  modelled; probably fine, but it is years of thermal cycling on open joints.

### Radiation and debris

- **During the build nobody is aboard** (robot tugs), so radiation is no problem for the build itself. It is not
  modelled, and that is fine.
- **For residents it is not modelled at all**, only noted. Two corrections to the note:
  - The 4.5 t per m2 figure is the classic free-space figure. In low orbit, inside Earth's magnetic field, less is
    needed; how much less depends strongly on the orbit.
  - The 50 mm glass is 12.5 g per cm2, about what the ISS hull gives, so it is not nothing: it stops trapped
    electrons and soft protons. What it does not stop is cosmic rays and the hard protons of the inner belt and the
    South Atlantic Anomaly, and the 700 km polar orbit was chosen for sunlight, not for dose. Rough: 1 to 2 mSv a
    day behind the glass, so a resident passes NASA's 600 mSv career limit in one to two years.
  - This is a real trade: the dawn-dusk orbit gives sunlight without mirrors but the worst radiation and debris in
    low orbit. A low-inclination orbit near 500 km needs far less shielding but needs mirrors or lamps.
- **Debris is the bigger build-phase risk and is not modelled.** The glass is in orbit for 5 to 56 years before anyone
  moves in. Rough: 1.3 million m2 of vault at 700 to 850 km takes a hit from something over 1 cm about once a
  month, and tens of thousands of millimetre-sized hits a year. No pane replacement, no spare panes in the launch
  count.

### What I would change first

1. Drag from the mass and area actually built at each moment, with a solar-cycle density curve.
2. Count spin-up, tug and station-keeping propellant for the drums; put the berths on the structure.
3. A debris model: hits per year by size, panes replaced, spares in the launch count.
4. A dose figure per orbit choice, and shielding sized from it instead of the free-space 4.5 t per m2.
