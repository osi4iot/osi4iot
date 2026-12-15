// Written from fem/materials.csv and materials_additional.csv of fem_go_lib: do not edit it.
// UPDATE_MATERIALS_SKILL=1 go test ./function_library -run TestMaterialsSkill

export const MATERIALS_SKILL_MD = `---
name: materials
description: "Mechanical and thermal properties of 78 materials: steels, cast irons, aluminium, copper, titanium, concretes, masonry, mortar, timber, stone, glass, polymers, composites, insulation and soils (E, Poisson, density, unit weight, fy, strengths, G, thermal expansion, conductivity, specific heat, standard). Use it whenever the user asks for a property of a material, compares materials or asks which ones the calculations know."
version: "1.1"
tags: [materials, structures, reference]
---

# Properties of materials

1. Read the resource table.md (all the materials, by families). For other
   properties (creep, kmod, fatigue, soils…), additional.md.
2. Answer only with those values, with their unit, the material (and its
   standard) and what kind of value it is: nominal, characteristic, mean or
   typical. Give the ranges as ranges. What is not there, say that it is not in
   the table: do not fill it in from memory without saying so.
3. They are for preliminary design and teaching: for a design, the code in
   force or the data of the manufacturer.

## Conventions

- E and G in GPa, γ in kN/m³, ρ in kg/m³, strengths and fy in MPa, at about
  20 °C.
- Ductile metals: tensile strength is fu; in compression, fy, and buckling
  governs slender members. Concrete: E = Ecm (quartzite aggregate), tension =
  fctm (mean), compression = fck. Timber and composites: parallel to the grain
  or the fibres. Masonry: of the masonry, not of the unit. Soils: tension 0,
  compression = qu.
- Steel: γ = 78.5 kN/m³ is the usual design value; ρ = 7850 gives 77.0, which is
  what the calculations use for the own weight.

## With fem_solver

The materials of a model are written by their name or their id ("materials":
{"m": "S355"}), never copying the values: the solver has the same table, in SI
units. A name on its own takes the representative material:

| Names | id | Material | E (GPa) |
|---|---|---|---|
| steel, acero, structural steel, acero estructural | M002 | Structural steel S275 | 210 |
| reinforcing steel, rebar, acero corrugado, acero de armar, acero para armaduras | M005 | Reinforcing steel B500S / B500SD | 200 |
| stainless steel, stainless, acero inoxidable, inoxidable, inox | M007 | Stainless steel 304 (1.4301) | 196.5 |
| cast iron, fundición, hierro fundido | M009 | Grey cast iron EN-GJL-150 to 350 | 110 |
| aluminium, aluminum, aluminio | M011 | Aluminium alloy 6061-T6 | 69 |
| copper, cobre | M014 | Copper (Cu-ETP / Cu-DHP) | 120 |
| brass, latón | M015 | Brass CuZn37 | 105 |
| bronze, bronce | M016 | Bronze (CuSn) | 110 |
| titanium, titanio | M017 | Titanium Ti-6Al-4V (Grade 5) | 114 |
| concrete, hormigón, reinforced concrete, hormigón armado, concreto | M023 | Reinforced concrete C25/30 (Spanish HA-25) | 31 |
| brick masonry, fábrica de ladrillo | M033 | Clay brick masonry | 3 |
| timber, wood, madera, sawn timber, madera aserrada | M038 | Softwood sawn timber C24 | 11 |
| glulam, glued laminated timber, madera laminada, madera laminada encolada, MLE | M041 | Glued laminated timber GL24h | 11.5 |
| granite, granito | M047 | Granite | 55 |
| glass, vidrio | M052 | Annealed soda-lime glass (float) | 70 |
| PVC | M057 | Rigid PVC (PVC-U) | 3.2 |
| plastic, plástico | M058 | High-density polyethylene (HDPE) | 1 |
| CFRP, carbon fibre, carbon fiber, fibra de carbono | M069 | CFRP (carbon fibre, unidirectional) | 190 |

Generic names that may be several materials (stone, polymer, soil, sand, clay,
masonry, C30) are not accepted: if the request does not tell which, ask.
Where there is a range, it calculates with its mean. Timber, masonry and
composites are anisotropic: right in bars, approximate in shells and 2D.
`;

export const MATERIALS_TABLE_MD = `# Materials

## Metals

| id | Material | Standard | Behaviour | E (GPa) | ν | γ (kN/m³) | ρ (kg/m³) | fy (MPa) | Tensile (MPa) | Compressive (MPa) | G (GPa) | α (1e-6/K) | λ (W/mK) | c (J/kgK) | Values | Notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| M001 | Structural steel S235 | EN 10025-2 | ductile | 210 | 0.3 | 78.5 | 7850 | 235 | 360–510 | 235 | 80.8 | 12 | 50 | 450 | nominal (standard) | ft = fu. Design compressive strength ≈ fy; buckling governs slender members. Choose toughness subgrade JR/J0/J2/K2. |
| M002 | Structural steel S275 | EN 10025-2 | ductile | 210 | 0.3 | 78.5 | 7850 | 275 | 410–560 | 275 | 80.8 | 12 | 50 | 450 | nominal (standard) | ft = fu. Design compressive strength ≈ fy; check buckling. |
| M003 | Structural steel S355 | EN 10025-2 | ductile | 210 | 0.3 | 78.5 | 7850 | 355 | 470–630 | 355 | 80.8 | 12 | 50 | 450 | nominal (standard) | ft = fu. Design compressive strength ≈ fy; check buckling. |
| M004 | Structural steel S460 | EN 10025-3/4 | ductile | 210 | 0.3 | 78.5 | 7850 | 460 | 540–720 | 460 | 80.8 | 12 | 50 | 450 | nominal (standard) | ft = fu. Design compressive strength ≈ fy; check buckling. |
| M005 | Reinforcing steel B500S / B500SD | UNE 36068 / EN 10080 | ductile | 200 | 0.3 | 78.5 | 7850 | 500 | ≥ 550 | 500 | 76.9 | 12 | 50 | 450 | characteristic | fu ≥ 550 MPa. Ductility: fu/fy ≥ 1.05 (B500S) or ≥ 1.15 (B500SD); εuk ≥ 5 % / 7.5 %. |
| M006 | Prestressing steel Y1860 (strand) | EN 10138 | ductile (low) | 195 | 0.3 | 78.5 | 7850 | 1640 | 1860 | — | 75 | 12 | 50 | 450 | characteristic | fy = fp0.1k ≈ 0.88·fpk. Consider relaxation (class 2: ρ1000 ≈ 2.5 %). Not used in compression. |
| M007 | Stainless steel 304 (1.4301) | EN 10088 / ASTM A240 | ductile | 193–200 | 0.29 | 77.8 | 7930 | 205 | 515–750 | 205 | 76.2 | 17 | 16 | 500 | minimum (standard) | Strong strain hardening; no yield plateau (fy = Rp0.2). Low thermal conductivity. |
| M008 | Stainless steel 316 (1.4401) | EN 10088 / ASTM A240 | ductile | 193 | 0.3 | 78.5 | 8000 | 205 | 515–690 | 205 | 74.2 | 16 | 15 | 500 | minimum (standard) | Better chloride resistance than 304. fy = Rp0.2. |
| M009 | Grey cast iron EN-GJL-150 to 350 | EN 1561 | brittle | 80–140 | 0.26 | 71–72 | 7290 | — | 150–400 | 570–1300 | 43.7 | 11 | 50 | 490 | typical | Much stronger in compression than in tension. Non-linear stress–strain curve. |
| M010 | Ductile cast iron EN-GJS-400-15 | EN 1563 | ductile | 160–170 | 0.275 | 70.5 | 7190 | 250 | 400 | 250 | 64.7 | 12 | 36 | 515 | minimum (standard) | Spheroidal graphite; elongation ≥ 15 %. |
| M011 | Aluminium alloy 6061-T6 | EN 573 / AA | ductile | 69 | 0.33 | 26.5 | 2700 | 275 | 310 | 275 | 25.9 | 23.6 | 167 | 896 | typical | Welding reduces strength in the heat-affected zone (HAZ) by up to ~50 %. EN minimum for extrusions: fy 240, fu 260 MPa. |
| M012 | Aluminium alloy 5083-H111 | EN 573 / AA | ductile | 70 | 0.33 | 26.1 | 2660 | 125 | 275 | 125 | 26.3 | 24 | 117 | 900 | typical | Marine alloy; good weldability and corrosion resistance. |
| M013 | Aluminium alloy 7075-T6 | EN 573 / AA | ductile | 72 | 0.33 | 27.5 | 2800 | 505 | 570 | 505 | 27.1 | 23.4 | 130 | 960 | typical | Very high strength; poor weldability. Aerospace use. |
| M014 | Copper (Cu-ETP / Cu-DHP) | EN 1652 | ductile | 110–130 | 0.34 | 87.5 | 8920 | — | 210–350 | — | 44.8 | 17 | 380 | 385 | typical | fy depends strongly on temper (annealed ~60 MPa, hard ~300 MPa). Cu-DHP conductivity ≈ 340 W/(m·K). |
| M015 | Brass CuZn37 | EN 12163 | ductile | 100–110 | 0.34 | 83 | 8460 | — | 300–500 | — | 39.2 | 20 | 120 | 380 | typical | Properties depend on temper. |
| M016 | Bronze (CuSn) | EN 1982 | ductile | 100–120 | 0.34 | 86–87 | 8820 | — | 250–500 | — | 41 | 18 | 60 | 380 | typical | Good wear and corrosion resistance. |
| M017 | Titanium Ti-6Al-4V (Grade 5) | ASTM B265 | ductile | 114 | 0.34 | 43.5 | 4430 | 880 | 900–1000 | 970 | 42.5 | 8.6 | 6.7 | 526 | typical | High strength-to-weight ratio; biocompatible. |
| M018 | Titanium-zinc sheet | EN 988 | ductile | 80–100 | 0.25 | 70 | 7140 | — | 150 | — | 36 | 22 | 110 | 390 | typical | Roofing/cladding; creeps at room temperature; large thermal expansion. |
| M019 | Lead | EN 12588 | ductile | 16 | 0.44 | 111 | 11310 | — | 12–18 | — | 5.6 | 29 | 35 | 130 | typical | Significant creep at room temperature. |
| M020 | Magnesium alloy AZ31B | ASTM B90 | ductile | 45 | 0.35 | 17.4 | 1770 | 200 | 260 | — | 16.7 | 26 | 96 | 1000 | typical | Lightest structural metal; prone to galvanic corrosion. |
| M021 | Inconel 625 | ASTM B443 | ductile | 205 | 0.31 | 82.8 | 8440 | 415 | 830–1000 | — | 78.2 | 12.8 | 9.8 | 410 | typical | Nickel superalloy; retains strength at high temperature. |
| M077 | Structural steel S420 | EN 10025-3/4 | ductile | 210 | 0.3 | 78.5 | 7850 | 420 | 520–680 | 420 | 80.8 | 12 | 50 | 450 | nominal (standard) | ft = fu. Design compressive strength ≈ fy; check buckling. |
| M078 | Structural steel A36 | ASTM A36 | ductile | 200 | 0.3 | 78.5 | 7850 | 250 | 400–550 | 250 | 76.9 | 12 | 50 | 450 | minimum (standard) | ft = fu. E = 200 GPa, the usual value with the American standards (29000 ksi). Design compressive strength ≈ fy; check buckling. |

## Concrete and masonry

| id | Material | Standard | Behaviour | E (GPa) | ν | γ (kN/m³) | ρ (kg/m³) | fy (MPa) | Tensile (MPa) | Compressive (MPa) | G (GPa) | α (1e-6/K) | λ (W/mK) | c (J/kgK) | Values | Notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| M022 | Plain concrete C20/25 (Spanish HM-20) | EN 1992 (EC2) / Spanish Structural Code | quasi-brittle | 30 | 0.2 | 23 | 2340 | — | 2.2 | 20 | 12.5 | 10 | 1.65 | 1000 | Ecm, fctm, fck (EC2) | E = Ecm with quartzite aggregate (limestone ×0.9; sandstone ×0.7; basalt ×1.2). Tension = fctm (mean). Compression = fck (characteristic). |
| M023 | Reinforced concrete C25/30 (Spanish HA-25) | EN 1992 (EC2) / Spanish Structural Code | quasi-brittle | 31 | 0.2 | 25 | 2550 | — | 2.6 | 25 | 12.9 | 10 | 2.3 | 1000 | Ecm, fctm, fck (EC2) | γ = 25 reinforced (23 plain). εc2 = 2 ‰, εcu2 = 3.5 ‰. Consider creep and shrinkage. λ = 2.3 with 1 % steel (2.0 plain). |
| M024 | Reinforced concrete C30/37 (Spanish HA-30) | EN 1992 (EC2) / Spanish Structural Code | quasi-brittle | 33 | 0.2 | 25 | 2550 | — | 2.9 | 30 | 13.8 | 10 | 2.3 | 1000 | Ecm, fctm, fck (EC2) | γ = 25 reinforced (23 plain). |
| M025 | Reinforced concrete C35/45 (Spanish HA-35) | EN 1992 (EC2) / Spanish Structural Code | quasi-brittle | 34 | 0.2 | 25 | 2550 | — | 3.2 | 35 | 14.2 | 10 | 2.3 | 1000 | Ecm, fctm, fck (EC2) | γ = 25 reinforced (23 plain). |
| M026 | Reinforced concrete C40/50 (Spanish HA-40) | EN 1992 (EC2) / Spanish Structural Code | quasi-brittle | 35 | 0.2 | 25 | 2550 | — | 3.5 | 40 | 14.6 | 10 | 2.3 | 1000 | Ecm, fctm, fck (EC2) | γ = 25 reinforced (23 plain). |
| M027 | Reinforced concrete C50/60 (Spanish HA-50) | EN 1992 (EC2) / Spanish Structural Code | quasi-brittle | 37 | 0.2 | 25 | 2550 | — | 4.1 | 50 | 15.4 | 10 | 2.3 | 1000 | Ecm, fctm, fck (EC2) | γ = 25 reinforced (23 plain). |
| M028 | High-strength concrete C70/85 (Spanish HA-70) | EN 1992 (EC2) / Spanish Structural Code | brittle | 41 | 0.2 | 25 | 2550 | — | 4.6 | 70 | 17.1 | 10 | 2.3 | 1000 | Ecm, fctm, fck (EC2) | More brittle: εcu2 < 3.5 ‰. Risk of explosive spalling in fire. |
| M029 | Ultra-high-performance concrete (UHPC) | AFGC / fib | quasi-brittle (fibre-reinforced) | 45–55 | 0.2 | 25–26 | 2600 | — | 7–15 | 150–200 | 20.8 | 11 | 2 | 1000 | typical | Usually contains steel fibres; tensile strength depends on fibre type and content. |
| M030 | Lightweight aggregate concrete LC25/28 | EN 1992 (EC2) section 11 | quasi-brittle | 12–20 | 0.2 | 16–20 | 1830 | — | 1.8–2.2 | 25 | 6.7 | 8 | 0.8 | 1000 | typical | E reduced by factor (ρ/2200)². |
| M031 | Autoclaved aerated concrete (AAC block) | EN 771-4 | brittle | 1.5–2.5 | 0.2 | 4–8 | 610 | — | 0.3–0.6 | 2–5 | 0.8 | 8 | 0.15 | 1000 | typical | Good thermal insulator; strength strongly depends on density. |
| M032 | Masonry mortar M5–M10 | EN 998-2 | brittle | 5–15 | 0.2 | 19–21 | 2040 | — | 1–3 | 5–10 | 4.2 | 11 | 1 | 1000 | typical | Designation M = compressive strength in MPa. |
| M033 | Clay brick masonry | EN 1996 (EC6) | brittle, anisotropic | 1–5 | 0.15–0.2 | 15–18 | 1680 | — | 0.1–0.4 | 4–10 | — | 6 | 0.8 | 1000 | typical | Values for the MASONRY (unit + mortar), not the brick alone. EC6: E ≈ 1000·fk; G ≈ 0.4·E. Tension ≈ flexural strength fxk. λ strongly depends on perforation. |
| M034 | Concrete block masonry | EN 1996 (EC6) | brittle, anisotropic | 3–8 | 0.2 | 17–21 | 1940 | — | 0.1–0.4 | 4–12 | — | 8 | 1 | 1000 | typical | Masonry values. G ≈ 0.4·E. Hollow blocks have lower λ. |
| M035 | Adobe / rammed earth | — | brittle | 0.1–1 | 0.2–0.3 | 15–20 | 1780 | — | 0.05–0.2 | 0.5–3 | 0.22 | 7 | 0.8 | 1000 | typical | Very moisture-sensitive; large scatter. |
| M036 | Gypsum plaster (set) | EN 13279 | brittle | 5–10 | 0.2 | 10–12 | 1120 | — | 1–2 | 5–10 | 3.1 | 18 | 0.5 | 1000 | typical | Loses strength when wet. |
| M076 | Reinforced concrete C45/55 (Spanish HA-45) | EN 1992 (EC2) / Spanish Structural Code | quasi-brittle | 36 | 0.2 | 25 | 2550 | — | 3.8 | 45 | 15 | 10 | 2.3 | 1000 | Ecm, fctm, fck (EC2) | γ = 25 reinforced (23 plain). |

## Timber

| id | Material | Standard | Behaviour | E (GPa) | ν | γ (kN/m³) | ρ (kg/m³) | fy (MPa) | Tensile (MPa) | Compressive (MPa) | G (GPa) | α (1e-6/K) | λ (W/mK) | c (J/kgK) | Values | Notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| M037 | Softwood sawn timber C18 | EN 338 | anisotropic | 9 | 0.3–0.4 | 3.7 | 380 | — | 10 | 18 | 0.56 | 4 | 0.12 | 1600 | E and ρ mean; strengths characteristic | Parallel to grain. fm,k = 18 MPa. ρmean 380 kg/m³. λ across the grain. |
| M038 | Softwood sawn timber C24 | EN 338 | anisotropic | 11 | 0.3–0.4 | 4.1 | 420 | — | 14.5 | 21 | 0.69 | 4 | 0.13 | 1600 | E and ρ mean; strengths characteristic | Parallel to grain. fm,k = 24; fv,k = 4; perpendicular to grain: E90 0.37 GPa, ft90 0.4, fc90 2.5 MPa. ρmean 420 kg/m³. |
| M039 | Softwood sawn timber C30 | EN 338 | anisotropic | 12 | 0.3–0.4 | 4.5 | 460 | — | 19 | 24 | 0.75 | 4 | 0.13 | 1600 | E and ρ mean; strengths characteristic | Parallel to grain. fm,k = 30. ρmean 460 kg/m³. |
| M040 | Hardwood D30 (e.g. oak) | EN 338 | anisotropic | 11 | 0.3–0.4 | 6.3 | 640 | — | 18 | 23–24 | 0.69 | 4 | 0.18 | 1600 | E and ρ mean; strengths characteristic | Parallel to grain. fm,k = 30. ρmean 640 kg/m³. |
| M041 | Glued laminated timber GL24h | EN 14080 | anisotropic | 11.5 | 0.3–0.4 | 4.1 | 420 | — | 19.2 | 24 | 0.65 | 4 | 0.13 | 1600 | E and ρ mean; strengths characteristic | Parallel to grain. fm,k = 24. ρmean 420 kg/m³. |
| M042 | Glued laminated timber GL28h | EN 14080 | anisotropic | 12.6 | 0.3–0.4 | 4.5 | 460 | — | 22.3 | 28 | 0.65 | 4 | 0.13 | 1600 | E and ρ mean; strengths characteristic | Parallel to grain. fm,k = 28. ρmean 460 kg/m³. |
| M043 | Glued laminated timber GL32h | EN 14080 | anisotropic | 14.2 | 0.3–0.4 | 4.8 | 490 | — | 25.6 | 32 | 0.65 | 4 | 0.13 | 1600 | E and ρ mean; strengths characteristic | Parallel to grain. fm,k = 32. ρmean 490 kg/m³. |
| M044 | Cross-laminated timber CLT (C24 layers) | EN 16351 | anisotropic | 11–12 | — | 4.5–5 | 480 | — | 14–16 | 21–24 | 0.69 | 4 | 0.13 | 1600 | typical | Parallel to grain of outer layers. Rolling shear: Gr ≈ 0.05 GPa, fr ≈ 1 MPa. |
| M045 | Oriented strand board OSB/3 | EN 300 / EN 12369-1 | anisotropic | 3.5–5 | — | 5.5–6.5 | 610 | — | 9 | 15 | 1.08 | 10 | 0.13 | 1700 | characteristic | Bending E in major direction. Moisture-sensitive. |
| M046 | Bamboo (culm) | ISO 22156 | anisotropic | 15–20 | 0.3 | 6–8 | 710 | — | 100–200 | 40–80 | — | 5 | 0.17 | 1600 | typical | Large scatter with species, age and moisture. |

## Stone, glass and ceramics

| id | Material | Standard | Behaviour | E (GPa) | ν | γ (kN/m³) | ρ (kg/m³) | fy (MPa) | Tensile (MPa) | Compressive (MPa) | G (GPa) | α (1e-6/K) | λ (W/mK) | c (J/kgK) | Values | Notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| M047 | Granite | EN 1926 / EN 12372 | brittle | 40–70 | 0.2–0.25 | 26–27 | 2700 | — | 7–25 | 100–250 | 22.4 | 8 | 2.8 | 1000 | typical | Tension ≈ flexural strength. |
| M048 | Marble / limestone | EN 1926 | brittle | 30–70 | 0.2–0.3 | 25–27 | 2650 | — | 5–15 | 50–200 | 20 | 7 | 2.3 | 1000 | typical | Large scatter between quarries. λ: limestone 1.4–2.3, marble 2.8. |
| M049 | Sandstone | EN 1926 | brittle | 10–40 | 0.2–0.3 | 22–25 | 2400 | — | 2–10 | 20–170 | 10 | 11 | 2.3 | 1000 | typical | Porous; sensitive to frost and water absorption. |
| M050 | Basalt | EN 1926 | brittle | 50–100 | 0.25 | 28–30 | 2960 | — | 10–30 | 150–300 | 30 | 7 | 3.5 | 1000 | typical | — |
| M051 | Slate | EN 12326 | brittle, anisotropic | 30–70 | 0.2–0.3 | 27–28 | 2800 | — | 7–20 | 100–200 | — | 9 | 2.2 | 1000 | typical | Anisotropic due to cleavage. |
| M052 | Annealed soda-lime glass (float) | EN 572 / EN 16612 | brittle | 70 | 0.22 | 25 | 2550 | — | 45 | 1000 | 28.7 | 9 | 1 | 720 | characteristic | No plasticity. Strength depends on load duration (kmod) and surface condition. |
| M053 | Heat-strengthened glass | EN 1863 | brittle | 70 | 0.22 | 25 | 2550 | — | 70 | 1000 | 28.7 | 9 | 1 | 720 | characteristic | fb,k = 70 MPa (surface prestress). |
| M054 | Thermally toughened (tempered) glass | EN 12150 | brittle | 70 | 0.22 | 25 | 2550 | — | 120 | 1000 | 28.7 | 9 | 1 | 720 | characteristic | fb,k = 120 MPa. Breaks into small fragments. Risk of spontaneous breakage from NiS inclusions (use heat-soak test). |
| M055 | Borosilicate glass | EN 1748-1 | brittle | 64 | 0.2 | 21.8 | 2220 | — | 40 | 1000 | 26.7 | 3.3 | 1.14 | 830 | typical | Low expansion; resistant to thermal shock. |
| M056 | Alumina (technical ceramic, 96–99.5 %) | — | brittle | 300–380 | 0.22 | 38–39 | 3920 | — | 200–300 | 2000–2600 | 139.3 | 8 | 30 | 880 | typical | Tensile value given = flexural strength. |

## Polymers and composites

| id | Material | Standard | Behaviour | E (GPa) | ν | γ (kN/m³) | ρ (kg/m³) | fy (MPa) | Tensile (MPa) | Compressive (MPa) | G (GPa) | α (1e-6/K) | λ (W/mK) | c (J/kgK) | Values | Notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| M057 | Rigid PVC (PVC-U) | ISO 1163 | viscoelastic | 2.4–4 | 0.38–0.4 | 13.7 | 1400 | — | 40–50 | 55–90 | 1.2 | 75 | 0.17 | 900 | typical (23 °C) | Properties drop with temperature and sustained load (creep). |
| M058 | High-density polyethylene (HDPE) | ISO 17855 | viscoelastic | 0.8–1.2 | 0.42–0.46 | 9.4 | 960 | — | 20–32 | 20–30 | 0.3 | 150 | 0.45 | 1800 | typical (23 °C) | Significant creep; use MRS / regression curves for pipes. |
| M059 | Polypropylene (PP) | ISO 19069 | viscoelastic | 1.3–1.8 | 0.42 | 8.9 | 910 | — | 30–40 | 40–55 | 0.5 | 120 | 0.22 | 1800 | typical (23 °C) | Brittle at low temperature (homopolymer). |
| M060 | Polyamide PA6 (nylon) | ISO 16396 | viscoelastic | 2–3 | 0.39 | 11.2 | 1140 | — | 70–80 | 80–100 | 0.9 | 90 | 0.25 | 1600 | typical (dry, 23 °C) | Absorbs moisture: E and strength drop when conditioned. |
| M061 | PMMA (acrylic) | ISO 7823 | brittle | 3–3.3 | 0.37 | 11.7 | 1190 | — | 65–75 | 100–120 | 1.1 | 75 | 0.18 | 1500 | typical (23 °C) | — |
| M062 | Polycarbonate (PC) | ISO 7391 | ductile (viscoelastic) | 2.3–2.4 | 0.37 | 11.8 | 1200 | — | 60–70 | 80–90 | 0.9 | 68 | 0.2 | 1200 | typical (23 °C) | High impact resistance; UV-sensitive if unprotected. |
| M063 | PTFE (Teflon) | ISO 13000 | viscoelastic | 0.4–0.6 | 0.46 | 21.3 | 2170 | — | 20–35 | 10–15 | 0.1712 | 120 | 0.25 | 1000 | typical (23 °C) | Very low friction (sliding bearings, μ ≈ 0.03–0.08). |
| M064 | Epoxy resin (cured) | — | brittle | 2.5–3.5 | 0.35 | 11–12 | 1170 | — | 50–80 | 100–150 | 1.1 | 55 | 0.2 | 1400 | typical (23 °C) | Loses stiffness above Tg (≈ 50–120 °C depending on system). |
| M065 | Natural rubber / neoprene (chloroprene) | EN 1337-3 | hyperelastic | 0.001–0.01 | 0.49–0.5 | 12–13 | 1270 | — | 15–25 | — | 0.0009 | 200 | 0.23 | 2140 | typical | Nearly incompressible. Elastomeric bearings use G ≈ 0.7–1.2 MPa. Thermal values for neoprene (natural rubber: λ 0.13, c 1100). E for calculation 2.7 MPa, so that G = 0.9 MPa. |
| M066 | Expanded polystyrene (EPS) | EN 13163 | foam | 0.003–0.01 | 0.1 | 0.15–0.3 | 20 | — | 0.1–0.3 | 0.06–0.25 | 0.003 | 60 | 0.035 | 1450 | typical | Compression = stress at 10 % strain (CS(10)). λ 0.031–0.040 depending on grade. |
| M067 | Extruded polystyrene (XPS) | EN 13164 | foam | 0.01–0.02 | 0.1 | 0.3–0.45 | 40 | — | 0.2–0.5 | 0.2–0.7 | 0.0068 | 70 | 0.032 | 1450 | typical | Compression = stress at 10 % strain. |
| M068 | GFRP (glass fibre reinforced polymer) | EN 13706 / CNR-DT 205 | anisotropic, linear-elastic brittle | 20–40 | 0.25–0.3 | 18–20 | 1940 | — | 200–1000 | 150–500 | — | 8 | 0.35 | 1000 | typical (fibre direction) | Transverse properties much lower. Reduce for environmental effects and creep. |
| M069 | CFRP (carbon fibre, unidirectional) | CNR-DT 200 / ACI 440 | anisotropic, linear-elastic brittle | 150–230 | 0.27–0.3 | 15–16 | 1580 | — | 1500–2500 | 1000–1500 | — | 0 | 5 | 900 | typical (fibre direction) | α ≈ 0 along fibres. Brittle failure without yielding. λ along fibres ~5–10, transverse ~0.5–1 W/(m·K). |
| M070 | AFRP (aramid / Kevlar) | ACI 440 | anisotropic, linear-elastic brittle | 70–125 | 0.3 | 14 | 1430 | — | 1200–2000 | 200–300 | — | -2 | 0.3 | 1400 | typical (fibre direction) | Very low compressive strength; sensitive to UV and moisture. Thermal values approximate. |

## Soils

| id | Material | Standard | Behaviour | E (GPa) | ν | γ (kN/m³) | ρ (kg/m³) | fy (MPa) | Tensile (MPa) | Compressive (MPa) | G (GPa) | α (1e-6/K) | λ (W/mK) | c (J/kgK) | Values | Notes |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| M071 | Soft clay | EN 1997 (EC7) / EN ISO 13370 | cohesive | 0.002–0.015 | 0.4–0.5 | 16–19 | 1780 | — | 0 | 0.025–0.05 | 0.0029 | — | 1.5 | 1700 | indicative | E in GPa (= 2–15 MPa). Compression = unconfined compressive strength qu. cu ≈ 12–25 kPa. Thermal values for moist soil. Requires a geotechnical survey. |
| M072 | Stiff / hard clay | EN 1997 (EC7) / EN ISO 13370 | cohesive | 0.015–0.1 | 0.3–0.4 | 19–21 | 2040 | — | 0 | 0.1–0.4 | 0.0213 | — | 1.5 | 1600 | indicative | E in GPa (= 15–100 MPa). c' ≈ 5–20 kPa, φ' ≈ 20–28°. |
| M073 | Loose sand | EN 1997 (EC7) / EN ISO 13370 | granular | 0.01–0.025 | 0.25–0.35 | 16–18 | 1730 | — | 0 | 0 | 0.0067 | — | 2 | 1100 | indicative | E in GPa (= 10–25 MPa). Cohesionless; φ' ≈ 28–32°. Dry sand λ ≈ 0.3–0.5. |
| M074 | Dense sand | EN 1997 (EC7) / EN ISO 13370 | granular | 0.03–0.08 | 0.3 | 18–21 | 1990 | — | 0 | 0 | 0.0212 | — | 2 | 1000 | indicative | E in GPa (= 30–80 MPa). Cohesionless; φ' ≈ 35–40°. |
| M075 | Gravel | EN 1997 (EC7) / EN ISO 13370 | granular | 0.1–0.2 | 0.3 | 19–22 | 2090 | — | 0 | 0 | 0.0577 | — | 2 | 1000 | indicative | E in GPa (= 100–200 MPa). Cohesionless; φ' ≈ 35–45°. |
`;

export const MATERIALS_ADDITIONAL_MD = `# Other properties, by family

| Family | Property | Symbol | Unit | Typical values | Use |
|---|---|---|---|---|---|
| All | Shear modulus | G | GPa | Isotropic: G = E/2(1+ν). Timber/composites: own value | Torsion, shear, shear deformation |
| All | Shear / flexural strength | fv, fm | MPa | Cannot be derived from ft/fc in brittle or anisotropic materials | Cross-section checks |
| All | Thermal diffusivity | a = λ/(ρ·c) | m²/s | Steel ≈ 1.4e-5; concrete ≈ 9e-7; timber ≈ 1.6e-7 | Transient heat transfer, fire analysis |
| All | Temperature dependence of thermal properties | λ(T), c(T) | — | Steel c peaks ≈ 5000 J/(kg·K) at 735 °C (EN 1993-1-2) | Fire design (EN 199x-1-2) |
| Metals | Yield strength | fy (Rp0.2) | MPa | S275: 275 | Basis of elastic/plastic design |
| Metals | Elongation at fracture / fu/fy ratio | A, fu/fy | %, — | S355: A ≥ 20 % | Ductility, redistribution, seismic design |
| Metals | Charpy impact toughness (subgrade) | KV | J | JR 27 J at 20 °C; J2 27 J at −20 °C | Brittle fracture in welded joints and cold conditions |
| Metals | Fatigue strength | Δσc | MPa | Detail categories 36–160 (EN 1993-1-9) | Bridges, cranes, machinery |
| Aluminium | Heat-affected zone reduction factor | ρhaz | — | ≈ 0.5–0.65 for 6061-T6 | Welded connections |
| Concrete | Stress–strain diagram strains | εc2, εcu2 | ‰ | 2.0 and 3.5 (≤ C50/60) | ULS section design |
| Concrete | Creep coefficient | φ(∞,t0) | — | 1.5–3.5 | Long-term deflections, prestress losses |
| Concrete | Shrinkage strain | εcs | ‰ | 0.3–0.6 | Cracking, prestress losses |
| Concrete | Exposure class / concrete cover | XC, XS, XD, XF… | — / mm | XC3: c ≈ 25–35 mm | Durability |
| Reinforcement | Strain at maximum load | εuk | % | B500S ≥ 5 %; B500SD ≥ 7.5 % | Ductility, seismic design |
| Prestressing | Relaxation at 1000 h | ρ1000 | % | Class 2 ≈ 2.5 % | Time-dependent losses |
| Timber | Bending strength | fm,k | MPa | C24: 24 | Defines the strength class |
| Timber | Shear / compression ⊥ / E ⊥ | fv,k, fc,90,k, E90 | MPa / GPa | C24: 4.0 / 2.5 / 0.37 | Bearing, shear in beams |
| Timber | Characteristic density | ρk | kg/m³ | C24: 350 | Design of connections |
| Timber | Modification and creep factors | kmod, kdef | — | kmod 0.6–1.1; kdef 0.6–2.0 | Service class and load duration |
| Timber | Charring rate | β0 | mm/min | Softwood 0.65; glulam 0.65; hardwood 0.5 | Fire resistance |
| Timber | Thermal expansion perpendicular to grain | α90 | 1e-6/K | ≈ 30–40 | Moisture/thermal movement across grain |
| Masonry | Characteristic masonry compressive strength | fk | MPa | Function of fb (unit) and fm (mortar) | Walls in compression |
| Masonry | Shear and flexural strength | fvk0, fxk1, fxk2 | MPa | fvk0 ≈ 0.1–0.3 | Walls under shear and lateral load |
| Glass | Treatment type and load duration | fb,k, kmod | MPa, — | Annealed 45; heat-strengthened 70; toughened 120 | Glass design |
| Laminated glass | Interlayer shear modulus | G (PVB, SGP) | MPa | PVB 0.1–1; SGP 10–200 (depends on T and duration) | Composite action between plies |
| Polymers | Glass transition temperature | Tg | °C | PMMA ~105; PC ~145; epoxy 50–120 | Maximum service temperature |
| Polymers | Creep / long-term modulus | Ec(t) | GPa | May drop 30–70 % at 50 years | Permanent loads |
| Composites | Orthotropic properties | E1, E2, G12, ν12 | GPa, — | CFRP: E2 ≈ 8–10 GPa | Laminate analysis |
| Composites | Ultimate strain and environmental factor | εfu, CE | %, — | CFRP εfu 1.5–2 %; CE 0.85–0.95 | Structural strengthening |
| Stone | Water absorption and frost resistance | — | % | Granite < 0.5 %; sandstone 2–10 % | Durability of facades and pavements |
| Insulation | Declared thermal conductivity | λD | W/(m·K) | EPS 0.031–0.040; XPS 0.030–0.036 | Thermal design (use manufacturer value) |
| Soils | Effective cohesion and friction angle | c', φ' | kPa, ° | Dense sand φ' 35–40° | Bearing capacity, earth pressure, stability |
| Soils | Undrained shear strength | cu | kPa | Soft clay 12–25 | Short-term behaviour of clays |
| Soils | Oedometer modulus / compression index | Eoed, Cc | MPa, — | Cc 0.1–0.5 in clays | Settlement |
| Soils | Over-consolidation ratio | OCR | — | 1 (NC) to > 4 | Behaviour and settlement |
| Soils | Permeability | k | m/s | Clay 1e-9; sand 1e-4 | Drainage, consolidation, dewatering |
| Soils | Modulus of subgrade reaction | ks | MN/m³ | Dense sand 50–150 | Slabs and footings on elastic foundation |
| Soils | Thermal properties vs moisture | λ, ρc | W/(m·K), MJ/(m³·K) | Clay 1.5 / 3.0; sand-gravel 2.0 / 2.0 (EN ISO 13370) | Ground heat loss, geothermal design |
`;
