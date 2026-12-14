# Shield, dose, debris, power and heat (item E)

2026-12-13. Regenerate with `python sim/shield_power.py` (about 15 s). It writes
`sim/shield_power_results.json` and the `sized` blocks in `station/drum.json`, `drum5.json` and
`drum6.json`, which the page reads. Hand checks: `python tools/check_shield_power.py`; spin-up with
the shield: `python tools/check_build_physics.py`.

**Concept level.** The sizing uses the shell model of `sim/cradle.py`. The dose and debris figures
are anchored on published numbers with stated uncertainty. They were not run through OLTARIS,
SPENVIS or ORDEM.

## What the author decided (2026-12-12)

- A 5 m water-equivalent radiation shield, always on. Clear water sits between two glass skins over
  the vault, and in tanks under the floor.
- The flat floor is kept (`docs/cradle-2026-12-12.md`).
- A solar collar sits at the sunward end, **square to the axis**. The 3D band used to flare 30
  degrees, which cost about a seventh of the light; it is now flat and sized for the town's
  electricity.
- No reactors, no mirrors.
- Design 6 keeps its own geometry and sizing (`docs/design6-2026-12-12.md`). Here it only gets the
  same dose, debris and battery model, so the three designs can be compared.

## 1. Mass, launches, cost and build time with the shield

**Sizing:** `sim/cradle.py`'s membrane shell of revolution, with both of its weight levers.
- The glass, hull, deck and town count toward the 5 m.
- Hoop carbon is at 800 MPa.

The collar, batteries and heat loops are added on top.

**Edge rings:** design 5 with two sections uses the beam model at the vault feet. The other cases
keep the membrane's corner ring inside the hull figure, which is conservative.

**Launches** include the spin-up propellant of the whole mass and the first year of spare panes. The
page also adds the assembly tugs' propellant and the berth trusses from item D.

| Design | Sections | People | Total | Water | Structure | Launches, V3 at 40 t | Launches, 18 m ship at 200 t (assumed) |
|---|---|---|---|---|---|---|---|
| 4, drum r 224 m, 2 rpm | 1 | 580 | 1.49 Mt | 1.39 Mt | 74 kt | 37,896 | 7,580 |
| 4 | 2 | 1,160 | 2.99 Mt | 2.79 Mt | 149 kt | 75,788 | 15,158 |
| 4 | 4 | 2,320 | 5.98 Mt | 5.58 Mt | 297 kt | 151,571 | 30,315 |
| 5, drum r 671 m, 1 rpm | 1 | 1,760 | 5.29 Mt | 4.81 Mt | 395 kt | 135,157 | 27,032 |
| **5 (default)** | **2** | **3,520** | **10.28 Mt** | **9.38 Mt** | **721 kt** | **262,516** | **52,504** |
| 6, torus 600 m (its own sizing) | – | 3,056 | 2.39 Mt | 0.93 Mt + 1.24 Mt PE | 88 kt | 59,702 | 11,941 |

**Water thickness after the dose lever:**
- Design 4: 4.63 m under the floor and 4.72 m in the vault.
- Design 5: 4.41 m and 4.72 m.

The lever saves 0.1 to 0.9 Mt against a full 5 m of water.

**Build time:**
- Florida: about 0.8 launches a day.
- Florida with Louisiana: about 8.8 a day.
- The 18 m ship: 10 a day with 20 % weather scrubs, so 8 a day.

| Design | Florida only | Florida with Louisiana | 18 m ships, 10 a day |
|---|---|---|---|
| 4, one section | 130 years | 11.8 years | 2.6 years |
| 5, two sections | 898 years | 81.7 years | 18.0 years |
| 6 | – | – | 4.1 years |

**Cost** in trillions of dollars, hardware plus launches, before the tug propellant and trusses that
the page adds:

| Design | Stated goals, V3 / 18 m | Cheap, V3 / 18 m | Realistic, V3 / 18 m |
|---|---|---|---|
| 4, one section | 0.40 / 0.21 | 0.83 / 0.45 | 3.82 / 2.31 |
| 5, two sections | 2.86 / 1.54 | 5.87 / 3.25 | **27.45 / 16.95** |
| 6 | 0.64 / 0.34 | 1.30 / 0.71 | 6.00 / 3.62 |

- **Launches dominate.** The water itself is priced as a bulk good at $0.002/kg.
- **Spin-up propellant** with the shield's inertia: 21 kt for design 4 (one section), 215 kt for
  design 5 (two sections), 27 kt for design 6. In the page that adds 549 launches to design 4 and
  5,494 to design 5.

## 2. Dose per orbit and shield thickness

**Model:** the effective dose to a resident behind x m of water equivalent is two parts.

    dose(x) = T0 exp(-(x - 0.15) / 0.20 m) + G0 exp(-(x - 0.15) / 1.5 m)

- **T, trapped belt protons:** a soft spectrum. A 100 MeV proton has a range of 7.7 cm of water, a
  200 MeV one 26 cm, so they fall off fast.
- **G, galactic cosmic rays and their secondaries:** hard. Earth's atmosphere (10 m of water
  equivalent) takes about 500 mSv/yr in free space down to about 0.3 to 0.5 mSv/yr at
  high-latitude sea level. That is a factor of about 1,000, so the decay length is
  10 / ln(1000) = 1.45 m; 1.5 m is used.
- **0.15 m** is the pressure wall the anchors were measured or modelled behind.
- **A thin shield helps less than this curve says,** because of secondaries. That is a stated
  simplification.

**Anchors:**
- **ISS (400 km, 51.6°):** 0.2 to 0.5 mSv/day effective inside, about 110 mSv/yr, roughly half
  trapped and half GCR.
- **Equatorial orbit, Globus and Strout (OLTARIS):** about 19 mSv/yr behind the pressure vessel
  alone at 500 km and 5°. It rises to 40 at 10° and 148 at 15° as the orbit starts crossing the
  South Atlantic Anomaly.
- **Dawn-dusk orbit:** no published resident figure was found, so it is built from the ISS.
  - GCR is 2.5 to 3 times the ISS's, because a polar orbit spends a third of its time at high
    latitude.
  - Trapped protons are 2 to 3 times the ISS's, because the SAA gets stronger from 400 to 700 km.

Effective dose in mSv per year:

| Orbit | 0 m (wall only) | 1 m | 2 m | 3 m | 5 m | For an Earth-like 2.4 mSv/yr | For 20 mSv/yr (worker limit) | Uncertainty |
|---|---|---|---|---|---|---|---|---|
| Dawn-dusk SSO, 700 km (all three designs) | 300 | 87 | 44 | 22 | **5.9** | **6.4 m** | 3.2 m | factor 2 |
| Equatorial, 500 km, 0-5° | 19 | 8.6 | 4.4 | 2.2 | 0.6 | **2.9 m** | 0.2 m | factor 1.5 |
| 28.5°, 500 km (east from Florida) | 200 | 31 | 15 | 7.5 | 2.0 | 4.7 m | 1.5 m | factor 2 |

**What this means:**

1. **5 m in the dawn-dusk orbit is not quite Earth-like.**
   - It gives about 6 mSv a year (3 to 12).
   - Earth's natural background averages 2.4 (UNSCEAR), so that is two to three times it, a
     quarter to a third of a radiation worker's limit.
   - Over 80 years that is about 470 mSv, against about 190 on Earth.
   - About 6.4 m would be needed for Earth-like.
   - The page now shows this dose for all three designs.
2. **An equatorial orbit near 500 km would let most of the water go**, which was the author's open
   question.
   - About 2.9 m gives the Earth-like dose, against 6.4 m here.
   - About 0.2 m (the bare hull) meets the 20 mSv/yr limit Globus and Strout used.
   - Their "no shielding needed" is true for that limit, not for an Earth-like dose.
   - Scaling the water with the thickness gives rough water masses for an Earth-like dose:
     - design 5: about 5.1 Mt instead of 9.4;
     - design 6: about 1.1 to 1.3 Mt instead of 2.2.
   - **The price of that orbit:**
     - The light is different: the Sun comes from the side through the year and the station is in
       Earth's shadow for about 35 minutes of every 94-minute orbit.
     - Drag is higher at 500 km.
     - Launching needs a sea platform near the equator, or a large plane change from Florida.
     - The drums' sunlight design would have to be redone.
3. **28.5° from Florida** needs about 4.7 m for Earth-like, little better than here.

## 3. Debris and micrometeoroids on the glass

Cumulative flux on a randomly oriented surface, per m² per year:

| Orbit | ≥ 0.1 mm | ≥ 1 mm | ≥ 3 mm | ≥ 1 cm |
|---|---|---|---|---|
| Dawn-dusk SSO, 700 km | 3e-2 | 1e-3 | 1e-4 | 1e-5 |
| Equatorial, 500 km | 5e-3 | 1e-4 | 1e-5 | 1e-6 |

**Source:** orders of magnitude read off ORDEM 3.1, plus micrometeoroids (Grun, about 1e-5 above
1 mm). These are probably low: ORDEM 3.2 is 4 to 5 times higher at 3 mm and 1 cm, and MASTER-8 is 3
times higher at 1 cm.

**What a hit does to the outer 50 mm laminated pane:**
- **1 mm at 10 km/s (about 70 J):** a crater in the outer ply.
- **From about 3 mm (about 2 kJ):** the pane cracks through and is replaced.
- **1 cm (about 75 kJ):** it holes the pane. The cell's water boils into the hole and freezes over
  it. The water stops the fragments within its first metre, so it acts as a 5 m deep Whipple
  shield. The inner pane and the air are untouched, and a robot swaps the outer pane and tops up the
  cell.

| Design | Glass | 1 mm craters a year | Outer panes replaced a year | Cells holed a year (1 cm) | Spares a year |
|---|---|---|---|---|---|
| 4, one section | 157,000 m² | 157 | 16 | 1.6 | 81 t |
| 5, two sections | 1,199,000 m² | 1,199 | 120 | 12 | 619 t (16 V3 launches) |
| 6 | 198,000 m² | 198 | 20 | 2.0 | 102 t |

- The first year of spares is in the launch count. Later years belong in the running cost.
- At an equatorial 500 km orbit every number is about ten times lower.

## 4. Power and heat

**Drums 4 and 5:**
- **Electricity:** 4 kW a person for homes and life support, 1 kW for workshops, and 5.5 kW for the
  farm section's lamps (65 % of the diet, 45 m² of crops a person). That is 10.5 kW a person.
- **Design 6:** 16 kW a person, because it grows all its food including grown meat.
- **Collar:** 30 % cells, 90 % packing, sized for June (Sun 32° off its normal), with a 15 % margin
  for ageing and storage. It is square to the axis at the sunward end.
- **Batteries:** Li-ion at 200 Wh/kg and 80 % depth of discharge, for the 18.7-minute eclipses of
  May to August.
- **Heat:** everything that comes in leaves as infrared at 300 K. That is the sunlight on the floor,
  the electricity, and what the vault water absorbs beyond what its outer glass radiates.
  - Pumped loops through the floor water carry it to the tanks' outer skin, which acts as a
    one-sided radiator at 263 W/m² after Earth's infrared.

| Design | Electricity | Collar | Batteries | Heat out | Skin radiator can shed | Fins |
|---|---|---|---|---|---|---|
| 4, one section | 6.1 MW | 22,900 m², 16 m wide | 2.4 MWh, 12 t | 17 MW | 38 MW (144,000 m²) | none |
| 5, two sections | 37.0 MW | 139,000 m², 32 m wide | 14.4 MWh, 72 t | 128 MW | 224 MW (849,000 m²) | none |
| 6 (sim/design6.py) | 48.9 MW | 168,000 m², 79 m wide | 19.1 MWh, 95 t | 153 MW | 55 MW skin | 171,000 m² of fins |

**Daylight in the drums with the water.** The floor gets light only through the open end, low and
from one side, each spot lit half of every turn.
- **Before the water:** about 60 (equinox), 110 (December) and 230 (June) W/m².
- **Through 5 m of water:** about 22, 40 and 80 W/m². That is 40 % of the energy after four surfaces;
  two thirds of the visible light gets through, aqua.
- **Earth's ground:** 180 to 200 averaged over day and night.

So with the shield the drums are dim, and much dimmer than the torus (290 to 340 W/m²). A lot of the
light that enters through the sunward half of the vault leaves again through the far half without
reaching the floor.

## 5. In the page

- **The drums' data panel** shows:
  - mass with the shield;
  - the water thickness;
  - launches (parts, shield and sizing, build propellant);
  - build time;
  - the dose with its range;
  - debris;
  - power, collar and batteries;
  - heat and radiators;
  - the cost of the shield and the sizing.
- **The torus's panel** gets the dose, debris and battery rows.
- **Daylight:** the drums' row now includes the water.
- **Construction:** the drums play the shield as bulk cargo after the parts, at the pads' own rate.
  - Over that span the label tells the launches, years and tonnes.
  - The cargo ships reboost the drum when it sinks.
  - The collar is square to the axis and as wide as sized.
- **Out of scope:**
  - The order "pressurise before spin-up" (item H).
  - The running cost of the yearly spares.

## Sources

- Globus, A. and Strout, J., Orbital Space Settlement Radiation Shielding, NSS Journal of Space Settlement (2017): https://nss.org/wp-content/uploads/NSS-JOURNAL-Orbital-Space-Settlement-Radiation-Shielding.pdf
- Globus et al., Equatorial Low Earth Orbit (ELEO): An Orbital Incubator and Nursery, USU SmallSat: https://digitalcommons.usu.edu/cgi/viewcontent.cgi?article=5938&context=smallsat
- NASA OCHMO, Radiation Protection technical brief: https://www.nasa.gov/wp-content/uploads/2023/03/radiation-protection-technical-brief-ochmo.pdf
- ISS effective dose 0.2-0.5 mSv/day, half trapped protons and half GCR: https://pmc.ncbi.nlm.nih.gov/articles/PMC10919966
- SPENVIS AP8/AE8 for a 600 km SSO (proton dose dominates behind thin aluminium): https://arxiv.org/pdf/2003.08213
- NASA ORDEM 3.1, NASA/TP-20220004345: https://ntrs.nasa.gov/api/citations/20220004345/downloads/TP-20220004345_ORDEM31_Process_Doc_final_20220314.pdf
- Flux comparison of MASTER-8 and ORDEM 3.1: https://conference.sdo.esoc.esa.int/proceedings/sdc8/paper/11/SDC8-paper11.pdf
- NASA Orbital Debris Quarterly News 26-2 (ORDEM 3.2 against 3.1): https://ntrs.nasa.gov/api/citations/20220008828/downloads/ODQN%2026-2_final%20version.pdf
