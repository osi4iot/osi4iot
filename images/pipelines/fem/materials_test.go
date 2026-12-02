package fem

import (
	"encoding/csv"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The rows are possible, and in their units: a wrong factor is not seen in a result.
func TestMaterialsTable(t *testing.T) {
	if len(knownMaterials) != 78 {
		t.Error(len(knownMaterials))
	}
	ids := map[string]bool{}
	for _, k := range knownMaterials {
		if ids[k.ID] || k.Name == "" || k.Standard == "" || k.Behaviour == "" {
			t.Error(k.ID, "repeated or without its names")
		}
		ids[k.ID] = true
		in := func(what string, v, lo, hi float64) {
			if !(v >= lo && v <= hi) {
				t.Errorf("%s (%s): %s = %g", k.ID, k.Name, what, v)
			}
		}
		in("E", k.E, k.EMin, k.EMax)
		in("E", k.E, 1e6, 400e9)
		in("nu", k.Nu, 0.05, 0.499)
		in("rho", k.Rho, 10, 12000)
		in("k", k.K, 0.02, 400)
		in("c", k.C, 100, 2500)
		if !math.IsNaN(k.Alpha) {
			in("alpha", k.Alpha, -5e-6, 250e-6)
		} else if k.Family != "Soils" {
			t.Error(k.ID, "has no alpha")
		}
		// the unit weight is that of the density, with the scatter of the table
		weight := func(c string) float64 {
			var v float64
			fmt.Sscan(k.row[c], &v)
			return v * 1000 / 9.81
		}
		in("rho from the unit weight", k.Rho, 0.94*weight("unit_weight_kN_m3_min"), 1.06*weight("unit_weight_kN_m3_max"))
		// G is that of E and nu, in those that are isotropic
		var g float64
		fmt.Sscan(k.row["shear_modulus_G_GPa"], &g)
		if !k.anisotropic() {
			_, decimals, _ := strings.Cut(k.row["shear_modulus_G_GPa"], ".")
			tol := max(0.07*g, 0.5*math.Pow(10, -float64(len(decimals)))) // it is rounded
			in("G", k.G, 1e9*(g-tol), 1e9*(g+tol))
		} else if !math.IsNaN(k.G) {
			in("G", k.G, k.E/30, k.E/2)
		}
	}
}

// The names that are of several materials: any other is a mistake.
func TestMaterialNames(t *testing.T) {
	ambiguous := map[string]bool{"c30": true}
	for _, s := range strings.Fields("stone piedra piedranatural plastic plastico polymer polimero soil suelo terreno sand arena clay arcilla masonry fabrica mamposteria composite frp materialcompuesto brick ladrillo polystyrene poliestireno laminatedtimber") {
		ambiguous[s] = true
	}
	for key, list := range materialNames {
		if key == "" || (len(list) > 1) != ambiguous[key] {
			t.Errorf("%q: %d", key, len(list))
		}
		for _, k := range list {
			for _, d := range k.Defaults {
				if len(list) > 1 && materialKey(d) == key {
					t.Error("ambiguous default", d)
				}
			}
		}
	}
	for key := range ambiguous {
		if len(materialNames[key]) < 2 {
			t.Error(key, "is not there")
		}
	}
	for name, want := range map[string]string{
		"steel": "M002", " Acero ": "M002", "S275": "M002", "s 355": "M003", "Acero S420": "M077", "A36": "M078", "acero corrugado": "M005", "Acero  inoxidable": "M007", "fundición": "M009", "FUNDICION": "M009",
		"aluminum": "M011", "cobre": "M014", "latón": "M015", "bronce": "M016", "titanio": "M017", "Hormigón": "M023", "hormigon": "M023", "HA-25": "M023", "ha25": "M023", "H25": "M023", "H-25": "M023", "C25": "M023", "C25/30": "M023",
		"C30/37": "M024", "HA-30": "M024", "hormigón C30": "M024", "madera C30": "M039", "timber C30": "M039", "HA-45": "M076", "C45/55": "M076", "HM-20": "M022", "C24": "M038", "madera": "M038", "GL24h": "M041", "madera laminada": "M041",
		"vidrio": "M052", "fábrica de ladrillo": "M033", "granito": "M047", "PVC": "M057", "fibra de carbono": "M069", "M019": "M019", "Structural steel S355": "M003", "neopreno": "M065",
	} {
		if k, err := usualMaterial(name); err != nil || k.ID != want {
			t.Errorf("%q: %v %v", name, k, err)
		}
	}
	for name, want := range map[string]string{"C30": "Reinforced concrete C30/37 (Spanish HA-30) (M024), Softwood sawn timber C30 (M039)", "Piedra": "Granite", "arena": "Dense sand (M074)",
		"unobtanium": "there is no material", "": "there is no material", "-": "there is no material", "C99": "there is no material"} {
		if _, err := usualMaterial(name); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%q: %v", name, err)
		}
	}
}

// The values approved to calculate with a generic name.
func TestMaterialDefaults(t *testing.T) {
	for name, e := range map[string]float64{"acero": 210, "acero corrugado": 200, "acero inoxidable": 196.5, "fundición": 110, "aluminio": 69, "cobre": 120, "latón": 105, "bronce": 110, "titanio": 114, "hormigón": 31,
		"madera": 11, "madera laminada": 11.5, "vidrio": 70, "fábrica de ladrillo": 3, "granito": 55, "PVC": 3.2, "fibra de carbono": 190, "caucho": 0.0027} {
		k, err := usualMaterial(name)
		if err != nil {
			t.Error(err)
			continue
		}
		near(t, name, k.E, e*1e9, 1e-9)
	}
}

func TestNamedMaterial(t *testing.T) {
	const rest = `"problem":"structural","mesh":{"beam":{"L":4,"n":1}},"sections":{"s":{"shape":{"rect":[0.1,0.2]}}},"supports":[{"nodes":"start","fix":"fixed"}],"loads":[{"nodes":"end","fy":-1000},{"gravity":[0,-9.81]}]`
	_, a := solved(t, `{`+rest+`,"materials":{"m":"acero"}}`)
	_, b := solved(t, `{`+rest+`,"materials":{"m":{"E":210e9,"nu":0.3,"rho":7850}}}`)
	near(t, "uy", a.Nodes["uy"][1], b.Nodes["uy"][1], 1e-12)
	near(t, "77 kN/m3", a.Summary.Applied["fy"], -1000-7850*9.81*4*0.02, 1e-9)
	u := a.Summary.Structure.UsualMaterials["m"]
	if u.ID != "M002" || u.Usual != "Structural steel S275" || u.Standard != "EN 10025-2" || u.E != 210e9 || u.Rho != 7850 || u.K != 50 || u.C != 450 || u.ERange != nil || b.Summary.Structure.UsualMaterials != nil {
		t.Error(u)
	}
	near(t, "alpha", *u.Alpha, 12e-6, 1e-9)
	_, a = solved(t, `{`+rest+`,"materials":{"m":"granito"}}`)
	if u = a.Summary.Structure.UsualMaterials["m"]; u.ERange == nil || *u.ERange != [2]float64{40e9, 70e9} {
		t.Error(u)
	}
	if len(a.Warnings) != 0 {
		t.Error(a.Warnings)
	}
	for name, want := range map[string]string{"unobtanium": "materials.m: there is no material", "C30": `materials.m: "C30" may be several`} {
		if _, err := ParseJSON([]byte(`{` + rest + `,"materials":{"m":"` + name + `"}}`)); err == nil || !strings.Contains(err.Error(), want) {
			t.Error(err)
		}
	}
	// several, named and described; with a G of its own
	m, _ := solved(t, `{"problem":"structural","mesh":{"frame":{"x":[4],"y":[4],"z":[3]}},"materials":{"c":"C30/37","v":{"E":7},"w":"GL24h"},"sections":{"s":{"shape":{"rect":[1,1]}}},
"properties":[{"elements":"columns","section":"s","material":"c"},{"elements":"beamsX","section":"s","material":"v"},{"elements":"beamsY","section":"s","material":"w"}],"supports":[{"nodes":"base","fix":"fixed"}]}`)
	by := map[string]*Material{}
	for _, el := range m.elems {
		by[el.matName] = el.mat
	}
	if by["c"].E != 33e9 || by["v"].E != 7 || math.Abs(by["c"].G-33e9/2.4) > 1 || math.Abs(by["w"].G-0.65e9) > 1 {
		t.Error(by)
	}
	// not isotropic: as bars, yes; with torsion it needs G; in shells and the 2D continuum, a warning
	frame := func(name string) string {
		return `{"problem":"structural","mesh":{"beam":{"L":4,"n":1,"elemType":"FRAME3D"}},"materials":{"m":"` + name + `"},"sections":{"s":{"shape":{"rect":[1,1]}}},"supports":[{"nodes":"start","fix":"fixed"}]}`
	}
	if _, r := solved(t, frame("madera")); len(r.Warnings) != 0 {
		t.Error(r.Warnings)
	}
	if _, err := ParseJSON([]byte(frame("CFRP"))); err == nil || !strings.Contains(err.Error(), "needs G") {
		t.Error(err)
	}
	for name, want := range map[string]int{"madera": 1, "acero": 0, "fábrica de ladrillo": 1} {
		for _, typ := range []string{"SHELL3D", "QU04"} {
			_, r := solved(t, `{"problem":"structural","mesh":{"rect":{"lx":1,"ly":1,"nx":2,"ny":2,"elemType":"`+typ+`"}},"materials":{"m":"`+name+`"},"sections":{"s":{"t":0.1}},"supports":[{"nodes":"left","fix":"fixed"}]}`)
			if len(r.Warnings) != want || want == 1 && !strings.Contains(r.Warnings[0], "not isotropic") {
				t.Error(name, typ, r.Warnings)
			}
		}
	}
	// in heat problems and in both
	for _, text := range []string{
		`{"problem":"thermal","mesh":{"beam":{"L":4,"n":2}},"materials":{"m":"copper"},"sections":{"s":{"A":1}},"temperatures":[{"nodes":"start","T":0},{"nodes":"end","T":1}]}`,
		`{"problem":"thermomechanical","mesh":{"beam":{"L":2,"n":2}},"materials":{"m":"steel"},"sections":{"s":{"A":1,"Iz":1}},"analysis":{"type":"thermomechanical","dt":1,"steps":2,"T0":0,"Tref":0},"supports":[{"nodes":"start","fix":"fixed"}],"temperatures":[{"nodes":"end","T":1}]}`,
	} {
		if _, r := solved(t, text); r.Summary.Structure.UsualMaterials["m"].K == 0 {
			t.Error(text)
		}
	}
	// what the table has not is still missing
	for _, text := range []string{
		`{"problem":"electrical","mesh":{"beam":{"L":4,"n":2,"elemType":"BAR02"}},"materials":{"m":"copper"},"sections":{"s":{"A":1}},"voltages":[{"nodes":"start","V":0}]}`,
		`{` + strings.Replace(rest, `"loads":[`, `"loads":[{"elements":0,"dT":5},`, 1) + `,"materials":{"m":"grava"}}`,
	} {
		if _, err := ParseJSON([]byte(text)); err == nil {
			t.Error(text)
		}
	}
	// what is told can be written as JSON, also what has no alpha
	_, r := solved(t, `{`+rest+`,"materials":{"m":"grava"}}`)
	if text := mustJSON(t, r.Summary.Structure); strings.Contains(text, "alpha") || !strings.Contains(text, `"id":"M075"`) {
		t.Error(text)
	}
}

const materialsSkillFile = "../../admin_api/src/components/skill/builtinMaterialsSkill.ts"

// The skill materials of admin_api is written from the table:
// UPDATE_MATERIALS_SKILL=1 go test ./fem -run TestMaterialsSkill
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
		t.Errorf("%s is not that of materials.csv: run UPDATE_MATERIALS_SKILL=1 go test ./fem -run TestMaterialsSkill (%v)", path, err)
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
	for _, k := range knownMaterials {
		r := k.row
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
	data, err := os.ReadFile("materials_additional.csv")
	if err != nil {
		t.Fatal(err)
	}
	rows, err := csv.NewReader(strings.NewReader(string(data))).ReadAll()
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

const materialsSkillText = "// Written from images/pipelines/fem/materials.csv and materials_additional.csv: do not edit it.\n" +
	"// UPDATE_MATERIALS_SKILL=1 go test ./fem -run TestMaterialsSkill\n\n" +
	"export const MATERIALS_SKILL_MD = `---\n" +
	`name: materials
description: "Mechanical and thermal properties of 78 materials: steels, cast irons, aluminium, copper, titanium, concretes, masonry, mortar, timber, stone, glass, polymers, composites, insulation and soils (E, Poisson, density, unit weight, fy, strengths, G, thermal expansion, conductivity, specific heat, standard). Use it whenever the user asks for a property of a material, compares materials or asks which ones the calculations know."
version: "1.0"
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

Generic names that may be several materials (stone, plastic, soil, sand, clay,
masonry, C30) are not accepted: if the request does not tell which, ask.
Where there is a range, it calculates with its mean. Timber, masonry and
composites are anisotropic: right in bars, approximate in shells and 2D.
` + "`;\n\nexport const MATERIALS_TABLE_MD = `# Materials\n\n@TABLE@\n`;\n\nexport const MATERIALS_ADDITIONAL_MD = `# Other properties, by family\n\n@MORE@\n`;\n"

func mustJSON(t *testing.T, v any) string {
	t.Helper()
	data, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}
