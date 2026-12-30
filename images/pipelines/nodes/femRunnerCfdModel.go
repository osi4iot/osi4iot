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
	"slices"
	"strings"

	"github.com/osi4iot/fem_go_lib/cfd"
)

// The geometry of a wind around buildings, to see what is calculated (docs/cfd_viento.md §20): with cfdModelSlide the node
// leaves it as the 3D model of a slide each time it sends a job, or without sending one with payload.cfd.draw. It is
// cfd.Cases.Shapes of the model sent: the very triangles that OpenFOAM's mesher receives, before it fits its cells to them
// (cellSize). Each building is an object of its own, coloured and in a collection of the viewer by where
// its height comes from; those analysed, whose pressures are for the loads, are in red in a collection of their own. Around
// them is the domain (cfd.Cases.Domain): the box of air of one direction, that of the strongest wind of the message.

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
	analysed []cfdAnalysed // whose pressures are for the loads; the buildings are in the counts too
	domain   *cfdDomain    // the one drawn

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
	analysed := []map[string]any{}
	for _, a := range c.analysed {
		analysed = append(analysed, a.payload())
	}
	out := map[string]any{"total": c.Total, "height": c.Height, "levels": c.Levels, "catastro": c.Catastro, "added": c.Added, "assumed": c.Assumed,
		"assumedHeight": cfdDefaultHeight, "analysed": analysed}
	if d := c.domain; d != nil {
		out["domain"] = map[string]any{"direction": d.Direction, "length": math.Round(d.Length), "width": math.Round(d.Width), "height": math.Round(d.Height), "cell": d.Cell}
	}
	return out
}

// cfdDomain is the box of air of a direction (where the wind comes from): along the wind, across it and up, and the size
// of the cells it starts with, in metres
type cfdDomain struct{ Direction, Length, Width, Height, Cell float64 }

// cfdModelGroups is the collections of the model, in the order the viewer lists them, and their colours (sRGB); a wall is a
// face of the domain, translucent, through which the viewer picks what it encloses (extras.backdrop)
var cfdModelGroups = []struct {
	key, name, hex string
	wall           bool
}{
	{"analysed", "Analysed", "#e0243a", false},
	{heightTag, "Height given in metres", "#3b82c4", false},
	{heightLevels, "Height from its floors in the map", "#5fa8a0", false},
	{heightCatastro, "Height from the Catastro", "#58a55c", false},
	{heightCatastroBuilding, "Building only in the Catastro", "#b5c334", false},
	{heightAssumed, "Height assumed", "#e07b39", false},
	{"scene", "Objects of the scenes", "#8e6bbf", false},
	{"ground", "Ground", "#8a8f86", false},
	{"inlet", cfdDomainGroup, "#4aa3ff", true},
	{"outlet", cfdDomainGroup, "#ff9f4a", true},
	{"slip", cfdDomainGroup, "#c3ccd6", true},
	{"section", cfdSectionGroup, "#c9a6e8", true},
	{"edges", cfdDomainGroup, "#dfe7ef", false},
	{"domainGround", cfdDomainGroup, "#6f746c", false},
}

const (
	cfdDomainGroup  = "Domain of the calculation"
	cfdSectionGroup = "Section along the wind" // of the mesh of OpenFOAM (femRunnerCfdMesh.go)
	cfdWallOpacity  = 0.25
	cfdGroundPieces = 5.0 // the size of the pieces of the ground of the grid, m
)

// cfdAnalysed is a building whose pressures are for the loads, or an object of the scenes: From is as the fields of
// heightCounts (or scene)
type cfdAnalysed struct {
	Name   string
	Height float64
	From   string
}

func (a cfdAnalysed) payload() map[string]any {
	return map[string]any{"name": a.Name, "height": math.Round(a.Height*10) / 10, "from": a.From}
}

// analysedOf is what a job analyses
func (r *cfdRequest) analysedOf(model map[string]any) []cfdAnalysed {
	keys := map[string]string{heightTag: "height", heightLevels: "levels", heightCatastro: "catastro", heightCatastroBuilding: "added", heightAssumed: "assumed"}
	cases, _ := model["cases"].(map[string]any)
	buildings, _ := cases["buildings"].([]map[string]any)
	var out []cfdAnalysed
	seen := map[string]bool{}
	for k, b := range buildings {
		if name, _ := b["name"].(string); k < len(r.from) && slices.Contains(r.analysed, name) {
			h, _ := b["height"].(float64)
			out = append(out, cfdAnalysed{name, h, keys[r.from[k]]})
			seen[name] = true
		}
	}
	for _, name := range r.analysed {
		if !seen[name] {
			out = append(out, cfdAnalysed{Name: name, From: "scene"})
		}
	}
	return out
}

// cfdModelGlb is the model of a job as a binary glTF, in metres from the centre of the area: y up, x the east and -z the
// north, as the scenes are exported. from is where the height of each building comes from, in their order, and analysed the names of those whose pressures are kept.
// The domain is that of the direction calculated that is the nearest to direction, where a wind comes from.
func cfdModelGlb(model map[string]any, from, analysed []string, direction float64) ([]byte, *cfdDomain, error) {
	data, err := json.Marshal(model["cases"])
	if err != nil {
		return nil, nil, err
	}
	var cases cfd.Cases
	if err := json.Unmarshal(data, &cases); err != nil {
		return nil, nil, err
	}
	cases.Defaults()
	// over a terrain, the ground of the grid is in small pieces and that around it in larger ones; a flat one is of a piece
	buildings, surfaces, ground := cases.Shapes(0, cfdGroundPieces)
	margin := 0.0
	if ground == nil {
		margin = -1
	}
	domain := cases.Domain(direction, margin)
	w := newGlbWriter()
	object := func(name, group string, height float64, triangles [][3][3]float64, extras map[string]any) {
		label, group := cfdObjectName(name, group, height, analysed)
		w.add(label, group, triangles, extras)
	}
	for k, s := range buildings {
		name, f, extras := cfdBuildingObject(s.Name, k, from, cases.Buildings[k].Height)
		object(name, f, cases.Buildings[k].Height, s.Triangles, extras)
	}
	for _, s := range surfaces {
		object(s.Name, "scene", 0, s.Triangles, map[string]any{})
	}
	if ground == nil {
		w.add("Ground", "ground", domain.Ground.Triangles, map[string]any{})
	} else {
		w.add("Ground", "ground", ground.Triangles, map[string]any{})
		w.add("Ground around", "domainGround", domain.Ground.Triangles, map[string]any{})
	}
	drawn := w.addDomain(domain)
	glb, err := w.bytes()
	return glb, drawn, err
}

// cfdObjectName is the name of an object in the viewer and its group: those analysed have their own
func cfdObjectName(name, group string, height float64, analysed []string) (string, string) {
	label := name
	if height > 0 {
		label += fmt.Sprintf(" (%g m)", math.Round(height*10)/10)
	}
	if slices.Contains(analysed, name) {
		group, label = "analysed", "ANALYSED "+label
	}
	// the viewer takes the dots and the slashes out of the names: 12.1 m would be 121 m
	return strings.NewReplacer("/", " ", ".", ",", ":", " ", "[", "(", "]", ")").Replace(label), group
}

// cfdBuildingObject is the name of the building k of a job, its group (where its height comes from) and its extras
func cfdBuildingObject(name string, k int, from []string, height float64) (string, string, map[string]any) {
	f := heightAssumed
	if k < len(from) {
		f = from[k]
	}
	if name == "" {
		name = fmt.Sprintf("Building %d", k+1)
	}
	return name, f, map[string]any{"height": height, "heightFrom": map[bool]string{true: "assumed", false: f}[f == heightAssumed]}
}

// addDomain adds the box of the domain: its faces, named by what the air does there and cut in the cells of blockMesh (the
// viewer draws them as squares: extras.quads), and its edges
func (w *glbWriter) addDomain(d cfd.Domain) *cfdDomain {
	wind := fmt.Sprintf("wind from %g°", math.Round(d.Direction))
	for _, f := range []struct {
		shape      cfd.Shape
		name, kind string
	}{
		{d.Inlet, "Inlet, " + wind, "inlet"},
		{d.Outlet, "Outlet, " + wind, "outlet"},
		{d.Sides, "Sides, the air slips", "slip"},
		{d.Top, "Top, the air slips", "slip"},
	} {
		w.add(f.name, f.kind, f.shape.Triangles, map[string]any{"backdrop": "true", "quads": "true"})
	}
	var edges [][3][3]float64
	thick := math.Max(d.Length, d.Width) / 800
	for k := range 4 {
		next := (k + 1) % 4
		edges = append(edges, bar(d.Corners[k], d.Corners[next], thick)...)
		edges = append(edges, bar(d.Corners[4+k], d.Corners[4+next], thick)...)
		edges = append(edges, bar(d.Corners[k], d.Corners[4+k], thick)...)
	}
	w.add(fmt.Sprintf("Domain of %.0f x %.0f x %.0f m, %s", d.Length, d.Width, d.Height, wind), "edges", edges, map[string]any{})
	return &cfdDomain{d.Direction, d.Length, d.Width, d.Height, d.Cell}
}

// bar is a square bar from a to b, half its side beyond each: lines have the same width at any zoom, and many cards draw
// them of one pixel
func bar(a, b [3]float64, half float64) [][3][3]float64 {
	var u [3]float64
	l := math.Hypot(math.Hypot(b[0]-a[0], b[1]-a[1]), b[2]-a[2])
	if l == 0 {
		return nil
	}
	for k := range 3 {
		u[k] = (b[k] - a[k]) / l
	}
	// across it: horizontal, and the third; those of an upright bar are the axes
	v := [3]float64{-u[1], u[0], 0}
	if n := math.Hypot(v[0], v[1]); n > 1e-9 {
		v[0], v[1] = v[0]/n, v[1]/n
	} else {
		v = [3]float64{1, 0, 0}
	}
	n := [3]float64{u[1]*v[2] - u[2]*v[1], u[2]*v[0] - u[0]*v[2], u[0]*v[1] - u[1]*v[0]}
	var c [8][3]float64
	for k := range c {
		end, along := a, -half
		if k >= 4 {
			end, along = b, half
		}
		y, z := [4]float64{-half, half, half, -half}[k%4], [4]float64{-half, -half, half, half}[k%4]
		for i := range 3 {
			c[k][i] = end[i] + along*u[i] + y*v[i] + z*n[i]
		}
	}
	out := [][3][3]float64{{c[0], c[2], c[1]}, {c[0], c[3], c[2]}, {c[4], c[5], c[6]}, {c[4], c[6], c[7]}}
	for k := range 4 {
		m := (k + 1) % 4
		out = append(out, [3][3]float64{c[k], c[m], c[4+m]}, [3][3]float64{c[k], c[4+m], c[4+k]})
	}
	return out
}

// glbWriter gathers objects of flat triangles in a binary glTF of one buffer
type glbWriter struct {
	bin                                bytes.Buffer
	nodes, meshes, accessors, bufViews []map[string]any
	materials                          map[string]int
}

func newGlbWriter() *glbWriter {
	w := &glbWriter{materials: map[string]int{}}
	for k, c := range cfdModelGroups {
		w.materials[c.key] = k
	}
	return w
}

// add adds an object from its triangles (x east, y north, z up), each with its own normal: the faces are flat.
// material is the key of its group: its colour and its collection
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
	position := w.view(points, 4*len(points), 34962, 5126, len(points)/3, "VEC3")
	w.accessors[position]["min"], w.accessors[position]["max"] = lo, hi
	normal := w.view(normals, 4*len(normals), 34962, 5126, len(normals)/3, "VEC3")
	w.object(name, material, map[string]any{"attributes": map[string]any{"POSITION": position, "NORMAL": normal}}, extras)
}

// view adds values to the buffer, and gives their accessor
func (w *glbWriter) view(values any, size, target, component, count int, kind string) int {
	at := w.bin.Len()
	_ = binary.Write(&w.bin, binary.LittleEndian, values)
	w.bufViews = append(w.bufViews, map[string]any{"buffer": 0, "byteOffset": at, "byteLength": size, "target": target})
	w.accessors = append(w.accessors, map[string]any{"bufferView": len(w.bufViews) - 1, "componentType": component, "count": count, "type": kind})
	return len(w.accessors) - 1
}

// object adds the object of a primitive
func (w *glbWriter) object(name, material string, primitive, extras map[string]any) {
	primitive["material"] = w.materials[material]
	w.meshes = append(w.meshes, map[string]any{"name": name, "primitives": []any{primitive}})
	extras["collectionName"] = cfdModelGroups[w.materials[material]].name
	w.nodes = append(w.nodes, map[string]any{"name": name, "mesh": len(w.meshes) - 1, "extras": extras, "order": w.materials[material]})
}

func (w *glbWriter) bytes() ([]byte, error) {
	if len(w.nodes) == 0 {
		return nil, errors.New("there is nothing to draw")
	}
	// the viewer lists the collections as it finds them
	slices.SortStableFunc(w.nodes, func(a, b map[string]any) int { return a["order"].(int) - b["order"].(int) })
	for _, n := range w.nodes {
		delete(n, "order")
	}
	roots := make([]int, len(w.nodes))
	for k := range roots {
		roots[k] = k
	}
	var materials []any
	for _, c := range cfdModelGroups {
		var rgb [3]uint8
		if _, err := fmt.Sscanf(c.hex, "#%02x%02x%02x", &rgb[0], &rgb[1], &rgb[2]); err != nil {
			return nil, err
		}
		color := []float64{0, 0, 0, 1}
		for k, v := range rgb {
			color[k] = math.Round(math.Pow(float64(v)/255, 2.2)*1e4) / 1e4 // linear, as glTF has them
		}
		material := map[string]any{"name": c.name + " " + c.key, "doubleSided": true,
			"pbrMetallicRoughness": map[string]any{"baseColorFactor": color, "metallicFactor": 0, "roughnessFactor": 0.9}}
		if c.wall {
			color[3] = cfdWallOpacity
			material["alphaMode"] = "BLEND"
		}
		materials = append(materials, material)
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

// drawCfdModel leaves the geometry of a job as the 3D model of the slide of the settings, and gives the domain drawn
func (n *FemRunnerNode) drawCfdModel(ctx context.Context, slide string, model map[string]any, r *cfdRequest) (*cfdDomain, error) {
	glb, domain, err := cfdModelGlb(model, r.from, r.analysed, r.strongestFrom())
	if err != nil {
		return nil, fmt.Errorf("the model of the calculation was not drawn: %w", err)
	}
	return domain, n.saveCfdModel(ctx, slide, glb)
}

// saveCfdModel leaves a model as the 3D model of a slide, and tells the open viewers
func (n *FemRunnerNode) saveCfdModel(ctx context.Context, slide string, glb []byte) error {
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

// strongestFrom is where the strongest wind of the message comes from (0, the north, without one)
func (r *cfdRequest) strongestFrom() float64 {
	speed, from := 0.0, 0.0
	for _, t := range r.times {
		if t.Speed > speed {
			speed, from = t.Speed, t.Direction
		}
	}
	return from
}
