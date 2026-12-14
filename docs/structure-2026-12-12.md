# Structural integrity of design 5 with the 5 m water shield

2026-12-12. Regenerate every number here with `python sim/structure.py`; it also writes
`sim/results.json`. Inputs are `station/drum5.json` and `sim/inputs.json`.

Design 5: radius 671 m, 1 rpm, 0.75 g, two 100 m sections, and one half-circle glass vault
100 m high over the whole 200 m length. Air is 56.5 kPa. The hull is carbon composite.
The author's decision of today adds:

- 5 m of clear water between two glass skins over the vault
- 5 m of water in tanks under the floor, outside the hull
- a solar band on the outside of the rim

**This is a concept-level analysis, not a certification.** It is linear elastic except
for the cable check, and uses thin-shell, plate and ring theory. The vault is a 2D arch
per radian of the drum.

## Short answer

1. **The vault can no longer be a tension structure.** With air alone, the half circle
   is held up by the air, with every cable in tension. Five metres of water weighs
   33 to 39 kPa against 56.5 kPa of air. A net that may only pull would then settle
   into a shallow arch only 13 m high. That was found by solving the cable net, not
   assumed. Keeping the 100 m half circle needs bending, and then one skin is in
   compression.
   - With cables in both skins, the operating case already needs 6.2 MN/m of
     compression in a skin. The glass panes can take 3.2 MN/m. **Fails.**
   - **Fix:** carbon box ribs, not cables, along the arch in both skins, every 2.5 m:
     120 x 30 cm, 30 mm walls. They are 117 kg per m2 of vault (the cables were 20).
     They hide about 12 % of the sky seen straight up. The arch then deflects about
     1 m.
2. **The floor works as one 5 m deep sandwich:** hull, water tanks, outer tank wall.
   - Two skins of 6.9 cm carbon, before stiffeners, against 8.1 cm in one skin today.
   - The vault's weight nearly cancels its pull on the floor in operation, so the
     floor ends are fine then.
   - **They are not fine in two other cases:**
     - Pressurising before spin-up needs 1.9 m2 end rings. Spinning up first, which
       puts the tank water to work, avoids that.
     - Losing the air while spinning needs end rings of 1.4 m2 each in tension:
       about 14,500 t each.
3. **The tide is a near-resonance.** The Earth's gravity-gradient pull sweeps past the
   turning drum at 0.0330 Hz. The drum's n = 2 ring wave sits at 0.0335 Hz. With 2 %
   damping the rim would swing about 1.2 m. This needs a proper rotating-ring dynamic
   analysis, damping (baffled water), or a much stiffer ring (about 40 times).
4. **Mass:**
   - Structure without water and city: about 814,000 t, against 347,000 t today.
   - Water: 10.2 million t.
   - Total: about 11.2 million t, against 490,000 t today.

## Verification against known answers

| Check | Model | Exact | Error |
|---|---|---|---|
| Spinning pressurised ring, hoop force (frame elements) | 39.887 MN | 39.886 MN | 0.001 % |
| Same, as an axisymmetric cylinder (beam on foundation) | 39.886 MN | 39.886 MN | 0.000 % |
| Ring pinched by two forces, moment at the load (Roark) | 213.58 MN m | 213.59 MN m | 0.003 % |
| Same, change of diameter | 44,945 | 44,948 | 0.006 % |
| Edge-loaded long cylinder, edge displacement (Hetenyi) | 9.7235 m | 9.7235 m | 0.000 % |
| Same, largest moment | 105.84 MN m | 105.84 MN m | 0.001 % |
| Cable under uniform pressure, tension against p r (dynamic relaxation) | 14.960 MN | 14.957 MN | 0.021 % |
| Same, out-of-roundness of the found arc | 5e-6 | 0 | - |
| Drum ring under a catch: finite elements against a Fourier series | 302 MN m, 1,305 mm | 303 MN m, 1,305 mm | under 0.5 % |

## Assumptions

| | Value | Why |
|---|---|---|
| Hull laminate | E 110 GPa (hoop), 500 MPa tension (from drum5.json), 350 compression, x1.5 for stiffeners | hoop-tailored carbon |
| Cables | 1.5 GPa working, 3.0 GPa ultimate | as `plan/drum5_numbers.py`; carbon strand |
| Glass | 100 MPa design tension, 500 compression | as the vault basis text |
| Water pad | 10 kPa of gas over each water layer | water boils in vacuum below 2.3 kPa |
| Vault cell walls | 10 mm glass, so the water stays clear | |
| Floor webs | carbon, every 8 m round the drum and 16.7 m along it | matching the hull panels |
| Allowables | operating cases at the design allowables with x1.5 on buckling; accidents at ultimate (x1.5 for the hull) with x1.0 on buckling | |
| Catch | 1.9 MN, ramped in 0.5 s | `station/drum5.json` |
| Debris | 1 cm aluminium at 10 km/s | usual design case |

## Load cases

| Case | Air | Spin | Water | Kind |
|---|---|---|---|---|
| Operating | yes | yes | both layers | operating |
| Construction: air, no spin | yes | no | - | operating (avoidable by order) |
| Spinning, vault water not yet in | yes | yes | floor only | operating |
| Air lost while spinning | no | yes | both | accident |
| Half the vault water drained (one side) | yes | yes | half | accident |

Plus a Starship caught at a berth, the Earth's tide, spin-up, thermal gradients and the
failure cases below.

## Results

### Vault panes and water cells

Each cell holds water down to the pane below it. On steep parts of the arch the water
column grows, so cells must be short there.

- A 2.5 m wide, 50 mm pane takes 53.3 kPa net.
- That gives 18 cells per side: 5.6 m long along the arch at the feet, 16 m near the crown.
- Glass cell walls: 0.89 m2 per m2 of vault.
- Worst net pressure: inner pane 44 kPa, outer pane 53 kPa.

### Vault arch

Per metre round the drum, with cable nets in both skins:

| Case | N, MN/m | M, MN m/m | Skin forces, MN/m | Deflection | Verdict with cables |
|---|---|---|---|---|---|
| Operating | 4.10 | 33.7 | -6.20 to 7.33 | 5.5 m | slack net; panes take 3.23: **FAILS** |
| Construction, no spin | 5.90 | 4.5 | 1.72 to 3.57 | 0.7 m | ok |
| Spinning, no vault water | 5.80 | 6.2 | 1.27 to 3.79 | 0.9 m | ok |
| Air lost while spinning | -1.79 | 29.1 | -7.92 to 3.77 | 5.4 m | **FAILS** |
| Half the water drained | 5.03 | 35.2 | -5.00 to 9.09 | 11.4 m | **FAILS** |

With carbon ribs sized for the worst of these (23 MN per rib in design, 31 MN to buckle
over 16 m, local wall buckling checked) the vault holds in every case.

### Floor sandwich

The outward load is 97 kPa:

| Part | kPa |
|---|---|
| Air | 56.5 |
| Floor water | 36.9 |
| Rest | 3.9 |

Load effects along the floor are spread over a decay length of 59 m.

| Case | Vault feet pull inward | Hoop middle | Hoop ends | Skins at ends |
|---|---|---|---|---|
| Operating | -0.16 MN/m | 65.1 | 68.7 MN/m | 500 MPa (sized) |
| Construction, no spin | 4.97 | 43.0 | -69.0 | -502 MPa: needs 1.9 m2 end rings |
| Spinning, no vault water | 4.68 | 70.1 | -35.4 | -257 MPa |
| Air lost while spinning | -5.13 | 22.2 | 137.7 | 1,002 MPa: needs 1.4 m2 end rings (tension) |
| Half the water drained | 3.89 | 69.3 | -18.3 | -133 MPa |

- **Bending along the axis:** 14 MN m/m in operation (41 MPa), 77 MN m/m in the worst
  accident (225 MPa).
- **Webs:** 5 mm webs would be at 204 MPa in operation against 100. They need up to
  37 mm near the ends, 13 kg per m2 of floor on average.
- **Compression in the skins near the ends** (257 MPa): the panels between webs buckle
  at 29 MPa, so they need stringers every 2.2 m or closer. That fits inside the x1.5
  stiffener allowance.

### Drum ring: catch, modes, tide

- **Catch:** the 1.9 MN catch bends the ring by 36 MN m, x2.0 for the 0.5 s grab. That
  is 1 MPa in the skins, and the rim moves 58 mm at the berth. The 12 GN of hoop
  tension stiffens the ring about 20 times; without it the rim would move 1.3 m.
- **Modes,** turning frame, forward and backward waves:

  | Wave | Frequencies, Hz |
  |---|---|
  | n = 2 | 0.0068 and 0.0335 |
  | n = 3 | 0.031 and 0.051 |
  | n = 4 | 0.052 and 0.068 |
  | n = 5 | 0.072 and 0.085 |
  | n = 6 | 0.093 and 0.104 |

  The spin is at 0.0167 Hz.
- **The tide is NEAR RESONANCE:** the Earth's tidal pull passes at 0.0330 Hz.
  - Static response 57 mm; with 2 % damping, x20, so about 1.2 m.
  - A tension-dominated spinning ring has a wave that stands nearly still in space, so
    any slow space-fixed load finds it.
  - The inextensional ring formula with a Coriolis split used here is approximate.
    This needs a proper analysis.
- **Imbalance:** the centre of mass moves only 1.6 cm with a ship on (40 cm today),
  because the drum is now 20 times heavier.

### Spin-up and thermal

- **Spin-up in 24 h:** 5,500 MN m of torque and 7 GWh of energy. Shear in the hull is
  negligible.
- **Thermal stresses are small:**
  - glass against carbon frames, 30 K, 30 % restrained: 5.7 MPa
  - 40 K through the floor sandwich: 4.4 MPa
  - 20 K through the vault: 1.9 MPa

### Failure cases

| Case | Result |
|---|---|
| One vault cable or rib broken | neighbours at 2.25 GPa of 3.0 ultimate (margin +0.33); a pane left on one edge reaches 400 MPa: **fails** unless the cell walls hold it |
| One inner pane lost | the cell's water, up to 200 t, falls into the town |
| One outer pane lost | the cell boils off and freezes in vacuum; the inner pane holds the air alone at 106 MPa of 100: marginal (as today) |
| One hull panel joint failed | the tank wall alone at 948 MPa, about 2,400 at the corners: **fails**; the joints need crack-stopping straps stronger than the skin |
| 1 cm debris hit (71 kJ) | crater about 4.9 cm in glass, so the outer pane cracks through; 5 m of water stops the fragments; a thin bumper about 1 m outside would help |
| Air lost while spinning | with cables **fails**; with the ribs the vault holds and the end rings take the feet |
| Half the vault water drained | the same |

## What fails or is marginal, and the fix

| Component | Problem | Margin | Fix | Cost |
|---|---|---|---|---|
| Vault skins (cables) | compression under the water's weight | -48 % (6.2 needed, 3.2 available) | carbon ribs in both skins | +97 kg/m2 of vault, 12 % of the sky hidden |
| Floor ends | air lost while spinning | 1,002 against 750 MPa | end rings 1.4 m2 | 29,000 t for two |
| Floor ends | pressurised before spin-up | -502 against -350 MPa | spin up first | nothing |
| Floor webs | shear | 204 against 100 MPa | 13 to 37 mm webs | 13 kg/m2 of floor |
| Floor skins | panel buckling near the ends | 29 against 257 MPa | stringers every 2.2 m or closer | inside the x1.5 stiffener allowance |
| Hull panel joints | one joint failed | about 4.7x over | crack-stopping straps, joints stronger than the skin | small |
| Pane on a broken cable | cantilever | 400 against 100 MPa | secondary support from the cell walls | small |
| Drum ring | tidal near-resonance | 1 % from resonance | damping in the water, or a much stiffer ring | open |

## Mass of each component as now sized (two sections, t), for item J

| Component | Today | Sized now |
|---|---|---|
| Hull and deck | 180,446 | 155,935 |
| Vault glass, frames, cables or ribs | 163,641 | 448,529 |
| End rings | 0 | 29,063 |
| Floor tank walls and webs | 0 | 150,099 |
| Vault cell walls | 0 | 26,468 |
| Solar band | 0 | 1,897 |
| Berths | 2,460 | 2,460 |
| **Structure** | **346,547** | **814,452** |
| Water (shield) | 0 | 10,210,203 |
| City, soil, terrain | 143,345 | 143,345 |
| **All** | **489,891** | **11,168,000** |

Starting points for item J:
- A vault whose shape follows the loads, so it needs little or no compression in the
  skins.
- A floor arch or a closed tube cross-section, which cuts the floor's p r hoop force.
- Thinner water where the dose allows it.

## Out of scope

- Large-deflection and nonlinear material behaviour, except the cable check
- Shell action of the vault round the drum. The 2D per-radian model misses the hoop
  forces; the error is of order a/R, about 15 %, on the foot loads.
- Joint and fitting details, fatigue over many spin and thermal cycles, creep of the
  composite
- Sloshing of the water during spin-up and catches
- A full rotating-structure dynamic analysis: the tide result above needs one
- Seismic-like docking impacts beyond the ramped catch
- Debris statistics and pane replacement rates (item E)
- Optimisation (item J)

## Sources

- Roark's Formulas for Stress and Strain, 7th ed., Table 9.2 (thin rings)
- M. Hetenyi, Beams on Elastic Foundation, 1946 (edge-loaded cylinder)
- S. Timoshenko and S. Woinowsky-Krieger, Theory of Plates and Shells (long plates,
  plate buckling)
- B. G. Cour-Palais, hypervelocity impact crater depth in glass (NASA JSC, Space Shuttle
  window impact equation)
- G. H. Bryan, 1890, on the beats of vibrating revolving cylinders (Coriolis splitting
  of ring modes)
