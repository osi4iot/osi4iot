package fem

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
)

// maxUpdateBytes leaves room for the rest of the message: NATS takes 1 MB.
const maxUpdateBytes = 700_000

// an animation that was not asked for takes less of the line: at most this (autoAnimate)
const autoUpdateBytes = 400_000

// tooLargeError is a message over its limit: an animation by default is then written with fewer frames.
type tooLargeError struct{ msg string }

func (e *tooLargeError) Error() string { return e.msg }

// ViewerUpdate is a whole model in a message (femModelUpdate of dtm2sim): the
// viewer replaces with it the geometry, the results and the colour scales of the
// model that it shows, whose meshes must have the same names. Its arrays are
// little endian, in base64.
type ViewerUpdate struct {
	Version           int           `json:"version"`
	Fields            []ViewerField `json:"fields"`
	DeformationFields []string      `json:"deformationFields"`
	DeformationSigns  []float64     `json:"deformationSigns,omitempty"`
	Axes              [][]float64   `json:"axes,omitempty"` // as in ViewerMetadata
	ModeScales        []float64     `json:"modeScales"`
	Coefs             []float64     `json:"coefs"`
	// the frames that the viewer plays (options.animation)
	Animation *ViewerAnimation   `json:"animation,omitempty"`
	Spin      *ViewerSpin        `json:"spin,omitempty"`
	Meshes    []ViewerUpdateMesh `json:"meshes"`
	// options.superposition: what each state is
	States []ViewerState `json:"states,omitempty"`
	// the model (ShownModel)
	Model json.RawMessage `json:"model,omitempty"`
}

type ViewerUpdateMesh struct {
	Name   string `json:"name"`
	Points string `json:"points"` // float32: x, y, z of each point, in the axes of the glTF
	Index  string `json:"index"`  // uint32 (uint16 with Uint16): the point of each vertex, from 1
	// Options.geometry false: how many points and vertices it has, without Points nor Index. They are those of the
	// model that the viewer shows, which takes the update only if it has as many
	Same *[2]int `json:"same,omitempty"`
	// index, rings and labelOf are uint16: the mesh has at most 65535 points
	Uint16 bool `json:"uint16,omitempty"`
	// the values are of each label, not of each point: a symbol moves as a whole, so its points have the same
	// displacements (labelOf tells the label of each point)
	PerLabel bool `json:"perLabel,omitempty"`
	// Of each field (as in Fields) and mode: float32 at the points, or at the
	// vertices. Empty: zeros, or what the viewer does not draw in that mesh.
	// With Same, "<n>*" before the base64: each value is that of n in a row.
	Values  [][]string `json:"values"`
	Rings   string     `json:"rings,omitempty"` // uint32 (uint16 with Uint16)
	Symbols string     `json:"symbols,omitempty"`
	Of      []string   `json:"of,omitempty"` // as ViewerMesh.Of
	Labels  []string   `json:"labels,omitempty"`
	LabelOf string     `json:"labelOf,omitempty"` // uint32 (uint16 with Uint16): 1 + the label of each point
	LocalX  string     `json:"localX,omitempty"`  // float32: the local x of each shell element
	Lifts   string     `json:"lifts,omitempty"`   // float32: of the symbols, as ViewerMesh.Lifts
	// float32: of the bars, as ViewerMesh.AxisShift and ViewerMesh.BarAxes
	AxisShift string               `json:"axisShift,omitempty"`
	BarAxes   string               `json:"barAxes,omitempty"`
	Edges     string               `json:"edges,omitempty"` // as ViewerMesh.Edges
	Diagram   *ViewerUpdateDiagram `json:"diagram,omitempty"`
}

type ViewerUpdateDiagram struct {
	Field   string  `json:"field"`
	Offsets string  `json:"offsets"` // float32
	Scale   float64 `json:"scale"`
	Fixed   bool    `json:"fixed,omitempty"`
}

func packFloats(list []float64) string {
	zero := true
	out := make([]byte, 0, 4*len(list))
	for _, v := range list {
		zero = zero && v == 0
		out = binary.LittleEndian.AppendUint32(out, math.Float32bits(float32(v)))
	}
	if zero {
		return ""
	}
	return base64.StdEncoding.EncodeToString(out)
}

// packRuns writes the values as packFloats, and those that repeat in runs of the same length only once: a triangle of a
// membrane has one value for its three vertices, and a cable one for the 24 of its prism.
func packRuns(list []float64) string {
	for _, n := range []int{24, 12, 6, 4, 3, 2} {
		if len(list) == 0 || len(list)%n != 0 {
			continue
		}
		same := true
		for i := range list {
			if same = float32(list[i]) == float32(list[i-i%n]); !same {
				break
			}
		}
		if !same {
			continue
		}
		short := make([]float64, 0, len(list)/n)
		for i := 0; i < len(list); i += n {
			short = append(short, list[i])
		}
		if s := packFloats(short); s != "" {
			return fmt.Sprintf("%d*%s", n, s)
		}
		return ""
	}
	return packFloats(list)
}

// packInts writes integers as uint32, or as uint16 when small (all of them below 65536).
func packInts(list []int, small bool) string {
	out := make([]byte, 0, 4*len(list))
	for _, v := range list {
		if small {
			out = binary.LittleEndian.AppendUint16(out, uint16(v))
		} else {
			out = binary.LittleEndian.AppendUint32(out, uint32(v))
		}
	}
	return base64.StdEncoding.EncodeToString(out)
}

// perLabel gives the values of a mesh of symbols by label, when the points of each label have the same values (a
// symbol on a bar moves with the bar, point by point: not by label); nil otherwise.
func perLabel(mesh *ViewerMesh, fields []ViewerField, modes int) map[string][]float64 {
	if mesh.Symbols == "" || len(mesh.Labels) == 0 || len(mesh.LabelOf) == 0 {
		return nil
	}
	out := map[string][]float64{}
	for _, f := range fields {
		for k := range modes {
			key := fmt.Sprintf("%s__%d", f.ResultName, k+1)
			list := mesh.ResultFields[f.ResultName].ModalValues[key].Array
			if len(list) != len(mesh.LabelOf) {
				return nil
			}
			of, set := make([]float64, len(mesh.Labels)), make([]bool, len(mesh.Labels))
			for p, label := range mesh.LabelOf {
				if label < 1 || label > len(of) {
					return nil
				}
				if !set[label-1] {
					of[label-1], set[label-1] = list[p], true
				} else if float32(of[label-1]) != float32(list[p]) {
					return nil
				}
			}
			out[key] = of
		}
	}
	return out
}

// UpdateViewer analyses a model and writes the message that shows it in the
// viewer, with the options of ExportViewer.
func UpdateViewer(ctx context.Context, m *Model, opt Options, options any) (_ *ViewerUpdate, err error) {
	opt.Budget = opt.Budget.scoped()
	defer caught(&err, opt.Budget)
	var out *ViewerUpdate
	if m.mem != nil { // the membrane analysis has its own meshes (membrane_viewer.go)
		for most := autoStateFrames; ; most /= 2 {
			x, _, err := buildMembraneViewer(ctx, m, opt, options, most)
			if err != nil {
				return nil, err
			}
			out, err = x.update()
			var large *tooLargeError
			if errors.As(err, &large) && x.p.auto && x.shots {
				continue // animated without being asked: with the frames that fit
			}
			if err != nil {
				return nil, err
			}
			return out, nil
		}
	}
	err = buildViewer(ctx, m, opt, options, func(x *viewerExporter, _ *Result) error {
		var err error
		out, err = x.update()
		return err
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// update writes the message of the meshes built.
func (x *viewerExporter) update() (*ViewerUpdate, error) {
	out, err := x.updateOnce()
	var large *tooLargeError
	if errors.As(err, &large) && x.p.only == nil && x.dropped == nil {
		// without the second face of the shells, which nobody asked for, it may fit
		second := map[string]string{"top": "Shell_Bottom_Von_Mises", "mid": "Shell_Bottom_Von_Mises", "bottom": "Shell_Top_Von_Mises"}[x.p.surface]
		for _, v := range x.meshes {
			if v.onVertex[second] != nil {
				x.dropped = map[string]bool{second: true}
				return x.updateOnce()
			}
		}
	}
	return out, err
}

func (x *viewerExporter) updateOnce() (*ViewerUpdate, error) {
	var out *ViewerUpdate
	err := func() error {
		if x.content != nil {
			if err := x.content.onlyInFiles(); err != nil {
				return err
			}
		}
		x.live = true
		res, err := x.write()
		if err != nil {
			return err
		}
		// The derived results have no values. With options.superposition the viewer calculates them from a file alone;
		// otherwise (the principal forces of the shells), also from the message
		if x.content != nil {
			res.Metadata.ResultFields = slices.DeleteFunc(res.Metadata.ResultFields, func(f ViewerField) bool { return f.Derived != nil || f.Hidden })
		}
		out = &ViewerUpdate{Version: 1, States: res.Metadata.States, Fields: res.Metadata.ResultFields, DeformationFields: res.Metadata.DeformationFields,
			DeformationSigns: res.Metadata.DeformationSigns, Axes: res.Metadata.Axes,
			ModeScales: x.scales, Coefs: x.coefs, Animation: x.animation, Spin: res.Metadata.Spin}
		size := 0
		for i, mesh := range res.MeshResults {
			var points []float64
			for _, p := range x.meshes[i].points {
				points = append(points, p[0], p[2], -p[1])
			}
			small := len(x.meshes[i].points) <= math.MaxUint16
			u := ViewerUpdateMesh{Name: mesh.Name, Points: packFloats(points), Index: packInts(mesh.ElemConnectivities.Array, small), Uint16: small}
			// (the strips and the symbols change with the results)
			same := x.p.sameShape && mesh.Symbols == "" && mesh.Diagram == nil
			if same {
				u.Points, u.Index, u.Same = "", "", &[2]int{len(x.meshes[i].points), len(mesh.ElemConnectivities.Array)}
			} else {
				u.Edges = mesh.Edges
				size += len(u.Edges)
			}
			if mesh.Rings != nil {
				u.Rings = packInts(mesh.Rings, small)
			}
			u.Symbols, u.Of = mesh.Symbols, mesh.Of
			if len(mesh.LocalX) > 0 {
				u.LocalX = packFloats(mesh.LocalX)
				size += len(u.LocalX)
			}
			if len(mesh.Labels) > 0 {
				u.Labels, u.LabelOf = mesh.Labels, packInts(mesh.LabelOf, small)
				size += len(u.LabelOf)
			}
			if len(mesh.Lifts) > 0 {
				u.Lifts = packFloats(mesh.Lifts)
				size += len(u.Lifts)
			}
			if len(mesh.AxisShift) > 0 {
				u.AxisShift = packFloats(mesh.AxisShift)
				size += len(u.AxisShift)
			}
			if len(mesh.BarAxes) > 0 {
				u.BarAxes = packFloats(mesh.BarAxes)
				size += len(u.BarAxes)
			}
			if mesh.Diagram != nil {
				u.Diagram = &ViewerUpdateDiagram{mesh.Diagram.Field, packFloats(mesh.Diagram.Offsets), mesh.Diagram.Scale, mesh.Diagram.Fixed}
				size += len(u.Diagram.Offsets)
			}
			size += len(u.Points) + len(u.Index) + len(u.Rings)
			var drawn []ViewerField
			for _, f := range res.Metadata.ResultFields {
				if x.draws(x.meshes[i], f.ResultName) {
					drawn = append(drawn, f)
				}
			}
			byLabel := perLabel(&res.MeshResults[i], drawn, len(x.states))
			u.PerLabel = byLabel != nil
			for _, f := range res.Metadata.ResultFields {
				vals := mesh.ResultFields[f.ResultName]
				list := make([]string, vals.NumberOfModes)
				for k := range list {
					if x.draws(x.meshes[i], f.ResultName) {
						key := fmt.Sprintf("%s__%d", f.ResultName, k+1)
						if byLabel != nil {
							list[k] = packFloats(byLabel[key])
						} else if same {
							list[k] = packRuns(vals.ModalValues[key].Array)
						} else {
							list[k] = packFloats(vals.ModalValues[key].Array)
						}
						size += len(list[k])
					}
				}
				u.Values = append(u.Values, list)
			}
			out.Meshes = append(out.Meshes, u)
		}
		if x.p.auto && x.shots && size > autoUpdateBytes {
			return &tooLargeError{"the animation is too large for a message"}
		}
		if size > maxUpdateBytes {
			return &tooLargeError{fmt.Sprintf("the model is too large for a message (%d kB, and the most is %d kB): use a coarser mesh, fewer diagrams, fields or modes, geometry: false if only the results change, or fem.SaveToSlide", size/1000, maxUpdateBytes/1000)}
		}
		return nil
	}()
	if err != nil {
		return nil, err
	}
	return out, nil
}

// draws tells whether the viewer uses a field in a mesh: the forces of the bars
// are only seen in the strips, and each strip only has its own.
func (x *viewerExporter) draws(v *viewerMesh, field string) bool {
	if isDisplacement(field) {
		return true // they move the mesh
	}
	if v.symbols != "" {
		return false // a symbol is only moved, not coloured
	}
	if v.force != "" {
		return field == forceFields[v.force]
	}
	for _, name := range forceFields {
		if field == name {
			return false
		}
	}
	return true
}
