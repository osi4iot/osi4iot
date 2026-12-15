package function_library

// The built-in skill materials of admin_api is written from the table of materials of fem_go_lib:
// UPDATE_MATERIALS_SKILL=1 go test ./function_library -run TestMaterialsSkill

import (
	"encoding/csv"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/osi4iot/fem_go_lib/fem"
)

const materialsSkillFile = "../../admin_api/src/components/skill/builtinMaterialsSkill.ts"

// The skill materials of admin_api is written from the table:
// UPDATE_MATERIALS_SKILL=1 go test ./function_library -run TestMaterialsSkill
func TestMaterialsSkill(t *testing.T) {
	path := filepath.FromSlash(materialsSkillFile)
	if _, err := os.Stat(filepath.Dir(path)); err != nil {
		t.Skip("the source of admin_api is not here")
	}
	want := materialsSkill(t)
	if os.Getenv("UPDATE_MATERIALS_SKILL") != "" {
		if err := os.WriteFile(path, []byte(want), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	got, err := os.ReadFile(path)
	if err != nil || string(got) != want {
		t.Errorf("%s is not that of materials.csv: run UPDATE_MATERIALS_SKILL=1 go test ./function_library -run TestMaterialsSkill (%v)", path, err)
	}
}

func materialsSkill(t *testing.T) string {
	span := func(row map[string]string, lo, hi string) string {
		a, b := row[lo], row[hi]
		switch {
		case a == "":
			return "—"
		case a == b:
			return a
		case b == "": // a minimum
			return "≥ " + a
		}
		return a + "–" + b
	}
	one := func(v string) string {
		if v == "" {
			return "—"
		}
		return v
	}
	var table, names strings.Builder
	family := ""
	for _, k := range fem.KnownMaterials() {
		r := k.Row()
		if k.Family != family {
			family = k.Family
			fmt.Fprintf(&table, "\n## %s\n\n| id | Material | Standard | Behaviour | E (GPa) | ν | γ (kN/m³) | ρ (kg/m³) | fy (MPa) | Tensile (MPa) | Compressive (MPa) | G (GPa) | α (1e-6/K) | λ (W/mK) | c (J/kgK) | Values | Notes |\n|%s\n", family, strings.Repeat("---|", 17))
		}
		fmt.Fprintf(&table, "| %s |\n", strings.Join([]string{k.ID, k.Name, k.Standard, k.Behaviour, span(r, "E_GPa_min", "E_GPa_max"), span(r, "poisson_min", "poisson_max"),
			span(r, "unit_weight_kN_m3_min", "unit_weight_kN_m3_max"), r["density_kg_m3"], one(r["yield_strength_fy_MPa"]), span(r, "tensile_strength_MPa_min", "tensile_strength_MPa_max"),
			span(r, "compressive_strength_MPa_min", "compressive_strength_MPa_max"), one(r["shear_modulus_G_GPa"]), one(r["thermal_expansion_1e-6_per_K"]), r["thermal_conductivity_W_mK"], r["specific_heat_J_kgK"], k.ValueType, one(k.Notes)}, " | "))
		if len(k.Defaults) > 0 {
			fmt.Fprintf(&names, "| %s | %s | %s | %s |\n", strings.Join(k.Defaults, ", "), k.ID, k.Name, r["E_rep_GPa"])
		}
	}
	rows, err := csv.NewReader(strings.NewReader(fem.AdditionalMaterialsCSV())).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	var more strings.Builder
	for i, row := range rows {
		if i == 0 {
			more.WriteString("| Family | Property | Symbol | Unit | Typical values | Use |\n|---|---|---|---|---|---|\n")
			continue
		}
		fmt.Fprintf(&more, "| %s |\n", strings.Join(row, " | "))
	}
	text := materialsSkillText
	for a, b := range map[string]string{"@NAMES@": names.String(), "@TABLE@": table.String(), "@MORE@": more.String()} {
		if strings.ContainsAny(b, "`\\") || strings.Contains(b, "${") {
			t.Fatal("the table has what a template literal cannot have as it is")
		}
		text = strings.ReplaceAll(text, a, strings.TrimSpace(b))
	}
	return text
}

const materialsSkillText = "// Written from fem/materials.csv and materials_additional.csv of fem_go_lib: do not edit it.\n" +
	"// UPDATE_MATERIALS_SKILL=1 go test ./function_library -run TestMaterialsSkill\n\n" +
	"export const MATERIALS_SKILL_MD = `---\n" +
	`name: materials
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
@NAMES@

Generic names that may be several materials (stone, polymer, soil, sand, clay,
masonry, C30) are not accepted: if the request does not tell which, ask.
Where there is a range, it calculates with its mean. Timber, masonry and
composites are anisotropic: right in bars, approximate in shells and 2D.
` + "`;\n\nexport const MATERIALS_TABLE_MD = `# Materials\n\n@TABLE@\n`;\n\nexport const MATERIALS_ADDITIONAL_MD = `# Other properties, by family\n\n@MORE@\n`;\n"
