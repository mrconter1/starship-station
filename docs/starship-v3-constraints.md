# Starship V3 (Block 3) payload constraints

The station must launch as one piece inside a single Starship V3 payload bay and
must not expand after launch (no inflatable modules, no telescoping sections).
These are the limits it is designed against.

Noted 2026-12-07. SpaceX has not published a V3-specific payload guide; the bay
figures below come from the Starship Users Guide (v1 2020, rev 2021) and are
treated as valid for V3, which keeps the 9 m diameter. Recheck when SpaceX
publishes an updated guide.

## Payload bay (inner envelope)

| Item | Value | Source / note |
|---|---|---|
| Ship outer diameter | 9.0 m | Users Guide; V3 keeps 9 m |
| Payload dynamic envelope, diameter | **8.0 m** | Users Guide, standard fairing |
| Payload envelope height, standard | **~18 m** (cylinder ~17 m + ogive) | Secondary sources; check Fig. 4 of the guide |
| Payload envelope height, extended | 22 m | Users Guide "extended payload volume" |
| Usable volume | ~1,000-1,100 m3 | Secondary sources, unconfirmed |

## Mass

| Item | Value | Note |
|---|---|---|
| Payload to LEO, V3 reusable | **~100 t** | SpaceX target for Block 3 |
| Payload to LEO, Block 4 (later) | ~200 t (est.) | not used here |

## Design limits we adopt (with margin)

| Limit | Value | Why |
|---|---|---|
| Max hull diameter | **7.6 m** | 0.2 m radial clearance to the 8 m envelope for vibration and handling |
| Max length incl. docking ports | **17.0 m** | stays inside the standard (not extended) envelope |
| Max launch mass | **90 t** | 10 t held back for the payload adapter and growth margin |
| Target orbit | ~400 km, 51.6 deg | ISS-like LEO, reachable at full payload mass |

## Sources

- SpaceX, Starship Users Guide v1: https://www.spacex.com/media/starship_users_guide_v1.pdf
- Wikipedia, SpaceX Starship (Block 3 100 t, Block 4 200 t est.): https://en.wikipedia.org/wiki/SpaceX_Starship
- Payload Space, What to expect from Starship V3: https://payloadspace.com/what-to-expect-from-starship-v3/
- SatNews, Starship V3 debut (2026-05-14): https://satnews.com/2026/05/14/spacex-debuts-starship-v3-redefining-heavy-lift-launch-capability/
