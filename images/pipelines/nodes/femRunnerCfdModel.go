package nodes

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"

	"github.com/osi4iot/fem_go_lib/cfd"
)

// The geometry of a wind around buildings, to see what is calculated (docs/cfd_viento.md §20): with cfdModelSlide the node
// leaves it as the 3D model of a slide each time it sends a job, or without sending one with payload.cfd.draw. It is
// cfd.Cases.Shapes of the model sent: the very triangles that OpenFOAM's mesher receives, before it fits its cells to them
// (cellSize). Each building is an object of its own, coloured by where its height comes from.

// where the height of a building comes from
const (
	heightAssumed  = ""         // nothing says it: cfdDefaultHeight
	heightTag      = "height"   // its height in metres, of OpenStreetMap or a GeoJSON
	heightLevels   = "levels"   // its floors, of OpenStreetMap or a GeoJSON
	heightCatastro = "catastro" // the floors of the Catastro
	// a building that OpenStreetMap lacks, of the Catastro with its footprint
	heightCatastroBuilding = "catastro building"
)

// heightCounts is how many buildings of the job have their height from each place
type heightCounts struct {
	Total    int `json:"total"`
	Height   int `json:"height"`
	Levels   int `json:"levels"`
	Catastro int `json:"catastro"`
	Added    int `json:"added"`
	Assumed  int `json:"assumed"`
}

func countHeights(from []string) heightCounts {
	c := heightCounts{Total: len(from)}
	for _, f := range from {
		switch f {
		case heightTag:
			c.Height++
		case heightLevels:
			c.Levels++
		case heightCatastro:
			c.Catastro++
		case heightCatastroBuilding:
			c.Added++
		default:
			c.Assumed++
		}
	}
	return c
}

func (c heightCounts) payload() map[string]any {
	return map[string]any{"total": c.Total, "height": c.Height, "levels": c.Levels, "catastro": c.Catastro, "added": c.Added, "assumed": c.Assumed,
		"assumedHeight": cfdDefaultHeight}
}

// the colours of the model (sRGB)
var cfdModelColors = []struct{ key, name, hex string }{
	{heightTag, "Height given", "#3b82c4"},
	{heightLevels, "Height from its floors", "#5fa8a0"},
	{heightCatastro, "Height from the Catastro", "#58a55c"},
	{heightCatastroBuilding, "Building of the Catastro", "#b5c334"},
	{heightAssumed, "Height assumed", "#e07b39"},
	{"scene", "Object of a scene", "#8e6bbf"},
	{"ground", "Ground", "#8a8f86"},
}

// cfdModelGlb is the model of a job as a binary glTF, in metres from the centre of the area: y up, x the east and -z the
// north, as the scenes are exported. from is where the height of each building comes from, in their order.
func cfdModelGlb(model map[string]any, from []string) ([]byte, error) {
	data, err := json.Marshal(model["cases"])
	if err != nil {
		return nil, err
	}
	var cases cfd.Cases
	if err := json.Unmarshal(data, &cases); err != nil {
		return nil, err
	}
	cases.Defaults()
	const margin = 50.0
	buildings, surfaces, ground := cases.Shapes(margin, 5)
	if ground == nil {
		hx, hy := float64(cases.Grid.Nx)*cases.Grid.Dx/2+margin, float64(cases.Grid.Ny)*cases.Grid.Dx/2+margin
		a, b, c, d := [3]float64{-hx, -hy, 0}, [3]float64{hx, -hy, 0}, [3]float64{hx, hy, 0}, [3]float64{-hx, hy, 0}
		ground = &cfd.Shape{Triangles: [][3][3]float64{{a, b, c}, {a, c, d}}}
	}
	w := newGlbWriter()
	w.add("Ground", "ground", ground.Triangles, nil)
	for k, s := range buildings {
		f := heightAssumed
		if k < len(from) {
			f = from[k]
		}
		name := s.Name
		if name == "" {
			name = fmt.Sprintf("Building %d", k+1)
		}
		w.add(fmt.Sprintf("%s (%.1f m)", name, cases.Buildings[k].Height), f, s.Triangles,
			map[string]any{"height": cases.Buildings[k].Height, "heightFrom": map[bool]string{true: "assumed", false: f}[f == heightAssumed]})
	}
	for _, s := range surfaces {
		w.add(s.Name, "scene", s.Triangles, nil)
	}
	return w.bytes()
}

// glbWriter gathers objects of flat triangles in a binary glTF of one buffer
type glbWriter struct {
	bin                                bytes.Buffer
	nodes, meshes, accessors, bufViews []map[string]any
	materials                          map[string]int
}

func newGlbWriter() *glbWriter {
	w := &glbWriter{materials: map[string]int{}}
	for k, c := range cfdModelColors {
		w.materials[c.key] = k
	}
	return w
}

// add adds an object from its triangles (x east, y north, z up), each with its own normal: the faces are flat
func (w *glbWriter) add(name, material string, triangles [][3][3]float64, extras map[string]any) {
	lo, hi := [3]float32{math.MaxFloat32, math.MaxFloat32, math.MaxFloat32}, [3]float32{-math.MaxFloat32, -math.MaxFloat32, -math.MaxFloat32}
	var points, normals []float32
	for _, t := range triangles {
		var u, v, n [3]float64
		for a := range 3 {
			u[a], v[a] = t[1][a]-t[0][a], t[2][a]-t[0][a]
		}
		n = [3]float64{u[1]*v[2] - u[2]*v[1], u[2]*v[0] - u[0]*v[2], u[0]*v[1] - u[1]*v[0]}
		l := math.Sqrt(n[0]*n[0] + n[1]*n[1] + n[2]*n[2])
		if l == 0 {
			continue
		}
		for _, p := range t {
			q := [3]float32{float32(p[0]), float32(p[2]), float32(-p[1])}
			for a := range 3 {
				lo[a], hi[a] = min(lo[a], q[a]), max(hi[a], q[a])
			}
			points = append(points, q[:]...)
			normals = append(normals, float32(n[0]/l), float32(n[2]/l), float32(-n[1]/l))
		}
	}
	if len(points) == 0 {
		return
	}
	view := func(values []float32) int {
		at := w.bin.Len()
		_ = binary.Write(&w.bin, binary.LittleEndian, values)
		w.bufViews = append(w.bufViews, map[string]any{"buffer": 0, "byteOffset": at, "byteLength": 4 * len(values), "target": 34962})
		w.accessors = append(w.accessors, map[string]any{"bufferView": len(w.bufViews) - 1, "componentType": 5126, "count": len(values) / 3, "type": "VEC3"})
		return len(w.accessors) - 1
	}
	position := view(points)
	w.accessors[position]["min"], w.accessors[position]["max"] = lo, hi
	normal := view(normals)
	w.meshes = append(w.meshes, map[string]any{"name": name, "primitives": []any{map[string]any{
		"attributes": map[string]any{"POSITION": position, "NORMAL": normal}, "material": w.materials[material]}}})
	node := map[string]any{"name": name, "mesh": len(w.meshes) - 1}
	if extras != nil {
		node["extras"] = extras
	}
	w.nodes = append(w.nodes, node)
}

func (w *glbWriter) bytes() ([]byte, error) {
	if len(w.nodes) == 0 {
		return nil, errors.New("there is nothing to draw")
	}
	roots := make([]int, len(w.nodes))
	for k := range roots {
		roots[k] = k
	}
	var materials []any
	for _, c := range cfdModelColors {
		var rgb [3]uint8
		if _, err := fmt.Sscanf(c.hex, "#%02x%02x%02x", &rgb[0], &rgb[1], &rgb[2]); err != nil {
			return nil, err
		}
		color := []float64{0, 0, 0, 1}
		for k, v := range rgb {
			color[k] = math.Round(math.Pow(float64(v)/255, 2.2)*1e4) / 1e4 // linear, as glTF has them
		}
		materials = append(materials, map[string]any{"name": c.name, "doubleSided": true,
			"pbrMetallicRoughness": map[string]any{"baseColorFactor": color, "metallicFactor": 0, "roughnessFactor": 0.9}})
	}
	doc, err := json.Marshal(map[string]any{"asset": map[string]any{"version": "2.0", "generator": "osi4iot pipelines"}, "scene": 0,
		"scenes": []any{map[string]any{"nodes": roots}}, "nodes": w.nodes, "meshes": w.meshes, "materials": materials,
		"accessors": w.accessors, "bufferViews": w.bufViews, "buffers": []any{map[string]any{"byteLength": w.bin.Len()}}})
	if err != nil {
		return nil, err
	}
	for len(doc)%4 != 0 {
		doc = append(doc, ' ')
	}
	var out bytes.Buffer
	for _, v := range []uint32{0x46546c67, 2, uint32(12 + 8 + len(doc) + 8 + w.bin.Len()), uint32(len(doc)), 0x4e4f534a} {
		_ = binary.Write(&out, binary.LittleEndian, v)
	}
	out.Write(doc)
	_ = binary.Write(&out, binary.LittleEndian, []uint32{uint32(w.bin.Len()), 0x004e4942})
	out.Write(w.bin.Bytes())
	return out.Bytes(), nil
}

// drawCfdModel leaves the geometry of a job as the 3D model of the slide of the settings
func (n *FemRunnerNode) drawCfdModel(ctx context.Context, slide string, model map[string]any, from []string) error {
	glb, err := cfdModelGlb(model, from)
	if err != nil {
		return fmt.Errorf("the model of the calculation was not drawn: %w", err)
	}
	version := glbVersion(glb)
	if _, err := n.Fm.SaveSlideScene(ctx, n.GetGroupId(), n.GetDigitalTwinId(), slide,
		map[string]any{"version": version, "glb": base64.StdEncoding.EncodeToString(glb)}); err != nil {
		return fmt.Errorf("the model of the calculation was not left in the slide %s: %s", slide, strings.TrimSpace(err.Error()))
	}
	// the viewers that are open load it; also if the slide already had it, for one that does not show it yet
	if err := notifySlideScene(n.Fm, n.GetAssetId(), n.GetDigitalTwinId(), slide, version); err != nil {
		return fmt.Errorf("the model of the calculation is in the slide %s, but the open viewers were not told (reload the page): %w", slide, err)
	}
	return nil
}
