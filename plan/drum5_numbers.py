"""Derived numbers for design 5 (station/drum5.json): radius from gravity and
spin, hull from the hoop tension, vault cables from the arch radius.

    python plan/drum5_numbers.py

rewrites the derived fields and their basis text in station/drum5.json.
"""
import json, math
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
F = ROOT / 'station' / 'drum5.json'
D = json.loads(F.read_text(encoding='utf-8'))

G0 = 9.80665
g_floor = D['gravity_g']
w = D['spin_rpm'] * 2 * math.pi / 60
R = round(g_floor * G0 / w ** 2)
p = D['atmosphere_kpa'] * 1000
sigma, rho = 500e6, 1600                      # carbon composite: allowable stress, density
V = D['vault']
span = D['section_length_m'] * D['default_sections'] if V.get('spans_drum') else D['section_length_m']
rise = span / 2 if V.get('shape') == 'semicircle' else V['rise_m']
vr = (span / 2) ** 2 / (2 * rise) + rise / 2  # arch radius through both wall tops and the crown
arc = 2 * vr * math.asin(min(1, span / 2 / vr))
T = p * vr                                    # cable load across the arch, N per metre round the drum
cable_area = T * V['cable_spacing_m'] / 1.5e9 # 1.5 GPa working stress (carbon or aramid fibre)
cable_d = math.sqrt(4 * cable_area / math.pi)
cables_kg_m2 = cable_area * 1600 / V['cable_spacing_m'] * 1.25   # fibre plus fittings
vault_kg_m2 = V['glass_kg_m2'] + V['frames_kg_m2'] + cables_kg_m2
vault_on_floor = vault_kg_m2 * arc / span     # vault weight per m2 of floor
q = D['city_load_kg_m2'] + vault_on_floor     # what the floor carries round the drum, kg/m2
N = p * R + q * g_floor * G0 * R              # hoop tension in the floor, N/m
t = N / (sigma - rho * (w * R) ** 2)
hull = round(t * rho * 1.5)

D['radius_m'] = R
D['hull']['outer_kg_m2'] = hull
V.update({'rise_m': round(rise, 1), 'span_m': span, 'radius_m': round(vr, 1), 'arc_m': round(arc, 1),
          'cable_tension_MN_per_m': round(T / 1e6, 2), 'cable_diameter_m': round(cable_d, 3),
          'cables_kg_m2': round(cables_kg_m2, 1)})
D['basis']['radius'] = (f'{g_floor} g at {D["spin_rpm"]} rpm needs r = g / w^2 = {R} m. One turn a minute is below what almost anyone '
                        f'notices; the floor moves at {w * R:.0f} m/s.')
D['basis']['hull'] = (f'Hoop tension in the floor = p r + q g r with q = {q:.0f} kg/m2 carried by the floor ({D["city_load_kg_m2"]} of city, '
                      f'soil and terraces, {vault_on_floor:.0f} of vault): 56.5 kPa x {R} m + {q:.0f} x {g_floor * G0:.2f} x {R} = {N / 1e6:.1f} MN '
                      f'per metre. Carbon composite at 500 MPa, less its own spin load (rho v^2 = {rho * (w * R) ** 2 / 1e6:.0f} MPa): '
                      f'{t * 100:.1f} cm, {t * rho:.0f} kg/m2, x1.5 for stiffeners, liner and insulation = {hull} kg/m2, plus a 20 kg/m2 deck. '
                      '(p r assumes the floor alone holds the air pressure round the drum, like design 4. Shaping the floor as a shallow arch '
                      'across the drum, so floor and vault form one closed tube, would cut the pressure part to p x tube area: a later optimisation.)')
F.write_text(json.dumps(D, indent=2, ensure_ascii=False), encoding='utf-8')
print(f'R {R} m, rim {w * R:.1f} m/s; vault span {span} rise {rise} r {vr:.1f} arc {arc:.1f} m, cables {T / 1e6:.2f} MN/m, '
      f'{cable_d * 100:.1f} cm every {V["cable_spacing_m"]} m, vault {vault_kg_m2:.0f} kg/m2 ({vault_on_floor:.0f} on the floor); '
      f'N {N / 1e6:.1f} MN/m, t {t * 100:.2f} cm, hull {hull} kg/m2')
