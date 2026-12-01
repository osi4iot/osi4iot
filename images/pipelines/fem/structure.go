package fem

import (
	"fmt"
	"math"
	"sort"
	"strings"
)

// Structure tells what was analysed, so that who wrote the model (an LLM) can compare
// it with what was asked for: a result says nothing of a wrong geometry.
type Structure struct {
	Elements       map[string]int `json:"elements"` // type → how many
	Size           []float64      `json:"size"`     // along x, y (and z)
	Bars           []BarGroup     `json:"bars,omitempty"`
	OtherBars      int            `json:"otherBars,omitempty"` // in groups not listed
	SupportedNodes int            `json:"supportedNodes"`
}

// BarGroup is the bars of the same length and direction.
type BarGroup struct {
	Count  int     `json:"count"`
	Along  string  `json:"along"` // x, y, z or inclined
	Length float64 `json:"length"`
}

const maxBarGroups = 12

// Structure describes the model.
func (m *Model) Structure() *Structure {
	out := &Structure{Elements: map[string]int{}}
	lo, hi := m.bounds()
	for k := 0; k < m.Dim; k++ {
		out.Size = append(out.Size, round6(hi[k]-lo[k]))
	}
	supported := map[int]bool{}
	for _, x := range []*Model{m, m.thermal} {
		if x == nil {
			continue
		}
		for n, dofs := range x.fixed {
			if len(dofs) > 0 {
				supported[n] = true
			}
		}
	}
	out.SupportedNodes = len(supported)

	groups := map[BarGroup]int{}
	for _, el := range m.elems {
		out.Elements[el.typ.name]++
		if el.typ.kind == kindSolid || el.typ.kind == kindShell {
			continue
		}
		a, b := m.Nodes[el.nodes[0]], m.Nodes[el.nodes[1]]
		var d vec3
		length := 0.0
		for k := range d {
			d[k] = b[k] - a[k]
			length = math.Hypot(length, d[k])
		}
		g := BarGroup{Along: "inclined", Length: round6(length)}
		for k, name := range []string{"x", "y", "z"} {
			if math.Abs(d[k]) > (1-1e-9)*length {
				g.Along = name
			}
		}
		groups[g]++
	}
	for g, n := range groups {
		g.Count = n
		out.Bars = append(out.Bars, g)
	}
	sort.Slice(out.Bars, func(i, j int) bool {
		a, b := out.Bars[i], out.Bars[j]
		if a.Count != b.Count {
			return a.Count > b.Count
		}
		if a.Along != b.Along {
			return a.Along < b.Along
		}
		return a.Length < b.Length
	})
	if len(out.Bars) > maxBarGroups {
		for _, g := range out.Bars[maxBarGroups:] {
			out.OtherBars += g.Count
		}
		out.Bars = out.Bars[:maxBarGroups]
	}
	return out
}

func round6(v float64) float64 {
	if v == 0 {
		return 0
	}
	p := math.Pow(10, 5-math.Floor(math.Log10(math.Abs(v))))
	if r := math.Round(v*p) / p; !math.IsNaN(r) && !math.IsInf(r, 0) {
		return r
	}
	return v
}

// CheckSize compares the size of the model with the one wanted. The order of the axes
// and the zeros do not count: what matters is that a structure in space is not one bar.
func (m *Model) CheckSize(want []float64) error {
	order := func(list []float64) []float64 {
		var out []float64
		for _, v := range list {
			if v != 0 {
				out = append(out, v)
			}
		}
		sort.Float64s(out)
		return out
	}
	s := m.Structure()
	a, b := order(s.Size), order(want)
	same := len(a) == len(b)
	for i := 0; same && i < len(a); i++ {
		same = math.Abs(a[i]-b[i]) <= 0.01*math.Abs(b[i])
	}
	if same {
		return nil
	}
	var types []string
	for t, n := range s.Elements {
		types = append(types, fmt.Sprintf("%d %s", n, t))
	}
	sort.Strings(types)
	return fmt.Errorf("the model is not the structure described: its size is %v and expected_size is %v. It has %s, %d nodes and %d supported nodes. "+
		"Write all the nodes and elements of the structure (mesh.beam is a single straight beam) and call again", s.Size, want, strings.Join(types, ", "), len(m.Nodes), s.SupportedNodes)
}
