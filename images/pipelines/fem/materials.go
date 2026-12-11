package fem

import (
	_ "embed"
	"encoding/csv"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
)

// The materials, for who only gives a name: {"steel": "S275"}. materials.csv is the only
// source: from it also comes the skill materials of admin_api (builtinMaterialsSkill.ts,
// see TestMaterialsSkill). Its columns, besides the properties:
//   - E_rep_GPa, nu_rep: the values to calculate with, where there is a range;
//   - G_rep_GPa: of those that are not isotropic. Without it they have no G;
//   - default_for: the generic names that choose it ("steel"); aliases: its other names.
//     A name of several materials is ambiguous, and it is an error that names them.
//
//go:embed materials.csv
var materialsCSV string

// wideRange is the ratio of the extremes of E from which the range is told.
const wideRange = 1.5

// KnownMaterial is a row of materials.csv, in SI units; what it has not is NaN.
type KnownMaterial struct {
	ID, Family, Name, Standard, Behaviour string
	Notes, ValueType                      string
	Defaults, Aliases                     []string
	EMin, EMax                            float64
	Material
	row map[string]string
}

var knownMaterials, materialNames = readMaterials(materialsCSV)

// readMaterials reads the table, and who has each name.
func readMaterials(text string) ([]*KnownMaterial, map[string][]*KnownMaterial) {
	rows, err := csv.NewReader(strings.NewReader(text)).ReadAll()
	if err != nil {
		panic(fmt.Sprintf("materials.csv: %v", err)) // it is part of the program
	}
	var list []*KnownMaterial
	names := map[string][]*KnownMaterial{}
	for _, line := range rows[1:] {
		row := map[string]string{}
		for i, name := range rows[0] {
			row[name] = line[i]
		}
		num := func(column string, unit float64) float64 {
			if row[column] == "" {
				return math.NaN()
			}
			v, err := strconv.ParseFloat(row[column], 64)
			if err != nil {
				panic(fmt.Sprintf("materials.csv: %s of %s: %v", column, row["id"], err))
			}
			return v * unit
		}
		split := func(column string) []string {
			if row[column] == "" {
				return nil
			}
			return strings.Split(row[column], ";")
		}
		k := &KnownMaterial{ID: row["id"], Family: row["family"], Name: row["material"], Standard: row["designation_standard"], Behaviour: row["behaviour"],
			Notes: row["notes"], ValueType: row["value_type"], Defaults: split("default_for"), Aliases: split("aliases"),
			EMin: num("E_GPa_min", 1e9), EMax: num("E_GPa_max", 1e9), row: row,
			Material: Material{fy: num("yield_strength_fy_MPa", 1e6), E: num("E_rep_GPa", 1e9), Nu: num("nu_rep", 1), G: num("G_rep_GPa", 1e9), Rho: num("density_kg_m3", 1),
				Alpha: num("thermal_expansion_1e-6_per_K", 1e-6), K: num("thermal_conductivity_W_mK", 1), C: num("specific_heat_J_kgK", 1), Sigma: math.NaN()}}
		if math.IsNaN(k.Nu) {
			k.Nu = 0.3
		}
		if math.IsNaN(k.G) && !k.anisotropic() {
			k.G = k.E / (2 * (1 + k.Nu))
		}
		list = append(list, k)
		seen := map[string]bool{}
		for _, name := range append(append([]string{k.ID, k.Name}, k.Defaults...), k.Aliases...) {
			if key := materialKey(name); !seen[key] {
				seen[key] = true
				names[key] = append(names[key], k)
			}
		}
	}
	return list, names
}

func (k *KnownMaterial) anisotropic() bool { return strings.Contains(k.Behaviour, "anisotropic") }

var plainLetters = strings.NewReplacer("á", "a", "é", "e", "í", "i", "ó", "o", "ú", "u", "ü", "u", "ñ", "n")

// materialKey makes equal the ways of writing a name: "HA-25", "ha 25", "Hormigón HA 25".
func materialKey(name string) string {
	return strings.Map(func(r rune) rune {
		if r >= 'a' && r <= 'z' || r >= '0' && r <= '9' {
			return r
		}
		return -1
	}, plainLetters.Replace(strings.ToLower(name)))
}

// UsualMaterial is a material given by its name, with the values used (SI units).
type UsualMaterial struct {
	ID       string      `json:"id"`
	Usual    string      `json:"usual"`
	Standard string      `json:"standard"`
	E        float64     `json:"E"`
	ERange   *[2]float64 `json:"E_range,omitempty"` // when it is wide
	Nu       float64     `json:"nu"`
	Rho      float64     `json:"rho"`
	Alpha    *float64    `json:"alpha,omitempty"`
	K        float64     `json:"k"`
	C        float64     `json:"c"`
}

// usualMaterial finds a material by its name; the error tells what to ask or to give.
func usualMaterial(name string) (*KnownMaterial, error) {
	switch found := materialNames[materialKey(name)]; len(found) {
	case 1:
		return found[0], nil
	case 0:
		var names []string
		for _, k := range knownMaterials {
			if len(k.Defaults) > 0 {
				names = append(names, k.Defaults[0])
			}
		}
		sort.Strings(names)
		return nil, fmt.Errorf("there is no material %q in the table: give its E, nu, rho… as an object, or the name of one of the skill materials (%s, S355, HA-30, M019…)", name, strings.Join(names, ", "))
	default:
		var names []string
		for _, k := range found {
			names = append(names, fmt.Sprintf("%s (%s)", k.Name, k.ID))
		}
		return nil, fmt.Errorf("%q may be several materials: %s. If the request does not tell which, ask the user; then give its id", name, strings.Join(names, ", "))
	}
}

// namedMaterial reads a material that is only a name.
func (m *Model) namedMaterial(o *object, path, name, usual string) *Material {
	k, err := usualMaterial(usual)
	if err != nil {
		o.e.add(path, "%v", err)
		return nil
	}
	u := UsualMaterial{ID: k.ID, Usual: k.Name, Standard: k.Standard, E: k.E, Nu: k.Nu, Rho: k.Rho, K: k.K, C: k.C}
	if !math.IsNaN(k.Alpha) {
		alpha := k.Alpha
		u.Alpha = &alpha
	}
	if k.EMax > wideRange*k.EMin {
		u.ERange = &[2]float64{k.EMin, k.EMax}
	}
	if m.usual == nil {
		m.usual = map[string]UsualMaterial{}
	}
	m.usual[name] = u
	mat := k.Material
	return &mat
}

// warnMaterials warns of the materials given by their name that the 2D continuum and the
// shells do not represent: they take them as isotropic.
func (m *Model) warnMaterials() {
	done := map[string]bool{}
	for _, el := range m.elems {
		u, ok := m.usual[el.matName]
		if !ok || done[el.matName] || el.typ.kind != kindSolid && el.typ.kind != kindShell {
			continue
		}
		done[el.matName] = true
		if k, err := usualMaterial(u.ID); err == nil && k.anisotropic() {
			m.warnings = append(m.warnings, fmt.Sprintf("the material %s (%s) is not isotropic, and %s takes it as if it were, with its values in the main direction", el.matName, k.Name, el.typ.name))
		}
	}
}
