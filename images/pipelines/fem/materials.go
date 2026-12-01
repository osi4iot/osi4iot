package fem

import (
	"math"
	"sort"
	"strings"
)

// The usual materials, in SI units, for who only gives the name: {"steel": "S275"}. They
// are mean values of the books (Eurocodes 2, 3 and 9 for the structural ones), and the
// result tells which were used.
var usualMaterials = map[string]Material{
	"steel":           {E: 210e9, Nu: 0.3, Rho: 7850, Alpha: 1.2e-5, K: 50, C: 460},
	"stainless steel": {E: 200e9, Nu: 0.3, Rho: 7900, Alpha: 1.6e-5, K: 15, C: 500},
	"cast iron":       {E: 110e9, Nu: 0.26, Rho: 7200, Alpha: 1.05e-5, K: 50, C: 460},
	"aluminium":       {E: 70e9, Nu: 0.33, Rho: 2700, Alpha: 2.3e-5, K: 200, C: 900},
	"copper":          {E: 120e9, Nu: 0.34, Rho: 8960, Alpha: 1.7e-5, K: 390, C: 385},
	"brass":           {E: 100e9, Nu: 0.34, Rho: 8500, Alpha: 1.9e-5, K: 110, C: 380},
	"titanium":        {E: 110e9, Nu: 0.34, Rho: 4500, Alpha: 8.6e-6, K: 17, C: 520},
	"glass":           {E: 70e9, Nu: 0.23, Rho: 2500, Alpha: 9e-6, K: 1, C: 720},
	// along the grain, C24
	"timber": {E: 11e9, Nu: 0.3, G: 0.69e9, Rho: 420, Alpha: 5e-6, K: 0.13, C: 1600},
}

// The mean modulus of the concretes (Eurocode 2, table 3.1), by fck in MPa.
var concretes = map[string]float64{"c20": 30e9, "c25": 31e9, "c30": 33e9, "c35": 34e9, "c40": 35e9, "c45": 36e9, "c50": 37e9}

var materialAlias = map[string]string{
	"acero": "steel", "s235": "steel", "s275": "steel", "s355": "steel", "s420": "steel", "s460": "steel", "structural steel": "steel",
	"acero inoxidable": "stainless steel", "fundición": "cast iron", "fundicion": "cast iron", "hierro fundido": "cast iron",
	"aluminio": "aluminium", "aluminum": "aluminium", "cobre": "copper", "latón": "brass", "laton": "brass",
	"titanio": "titanium", "vidrio": "glass", "madera": "timber", "wood": "timber", "c24": "timber",
	"hormigón": "c25", "hormigon": "c25", "hormigón armado": "c25", "hormigon armado": "c25", "concrete": "c25", "reinforced concrete": "c25",
}

// UsualMaterial is a material given by its name, with the values used.
type UsualMaterial struct {
	Usual string  `json:"usual"`
	E     float64 `json:"E"`
	Nu    float64 `json:"nu"`
	Rho   float64 `json:"rho"`
	Alpha float64 `json:"alpha"`
	K     float64 `json:"k"`
	C     float64 `json:"c"`
}

// usualMaterial finds a material by its name: "steel", "S275", "C30/37", "HA-25"…
func usualMaterial(name string) (string, Material, bool) {
	key := strings.Join(strings.Fields(strings.ToLower(name)), " ")
	if to, ok := materialAlias[key]; ok {
		key = to
	}
	if m, ok := usualMaterials[key]; ok {
		return key, m, true
	}
	grade, _, _ := strings.Cut(key, "/")
	for _, prefix := range []string{"ha-", "ha", "hp-", "hm-"} { // the Spanish names
		if rest, ok := strings.CutPrefix(grade, prefix); ok {
			grade = "c" + rest
			break
		}
	}
	if e, ok := concretes[grade]; ok {
		return "concrete " + strings.ToUpper(grade), Material{E: e, Nu: 0.2, Rho: 2500, Alpha: 1e-5, K: 1.6, C: 1000}, true
	}
	return "", Material{}, false
}

func usualNames() string {
	var names []string
	for k := range usualMaterials {
		names = append(names, k)
	}
	sort.Strings(names)
	return strings.Join(append(names, "concrete", "C20…C50"), ", ")
}

// namedMaterial reads a material that is only a name.
func (m *Model) namedMaterial(o *object, path, name, usual string) *Material {
	found, mat, ok := usualMaterial(usual)
	if !ok {
		o.e.add(path, "there is no usual material %q: give its E, nu, rho…, or one of %s", usual, usualNames())
		return nil
	}
	if mat.G == 0 {
		mat.G = mat.E / (2 * (1 + mat.Nu))
	}
	mat.Sigma = math.NaN()
	if m.usual == nil {
		m.usual = map[string]UsualMaterial{}
	}
	m.usual[name] = UsualMaterial{Usual: found, E: mat.E, Nu: mat.Nu, Rho: mat.Rho, Alpha: mat.Alpha, K: mat.K, C: mat.C}
	return &mat
}
