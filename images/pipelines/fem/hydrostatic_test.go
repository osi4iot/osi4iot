package fem

import (
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"testing"
)

// wall is a vertical wall in the plane xz, b wide and h high, of nx·nz cells of two triangles, fixed at its foot.
func wall(b, h float64, nx, nz int, load string) string {
	var nodes, elems []string
	for j := 0; j <= nz; j++ {
		for i := 0; i <= nx; i++ {
			nodes = append(nodes, fmt.Sprintf("[%g,0,%g]", b*float64(i)/float64(nx), h*float64(j)/float64(nz)))
		}
	}
	at := func(i, j int) int { return j*(nx+1) + i }
	for j := 0; j < nz; j++ {
		for i := 0; i < nx; i++ {
			elems = append(elems, fmt.Sprintf("[%d,%d,%d]", at(i, j), at(i+1, j), at(i+1, j+1)), fmt.Sprintf("[%d,%d,%d]", at(i, j), at(i+1, j+1), at(i, j+1)))
		}
	}
	return `{"problem":"structural","elemType":"SHELL3D","nodes":[` + strings.Join(nodes, ",") + `],"elements":[` + strings.Join(elems, ",") + `],
"materials":{"m":{"E":30e9,"nu":0.2}},"sections":{"s":{"t":0.2}},"supports":[{"nodes":{"z":0},"fix":"fixed"}],"loads":[` + load + `]}`
}

// The pressure of the water on a wall: γh²b/2, at h/3 from its foot; above the level, nothing.
func TestHydrostatic(t *testing.T) {
	const b, h, gamma = 1.0, 3.0, 9810.0
	_, r := solved(t, wall(b, h, 2, 6, `{"elements":"all","hydrostatic":{"level":3,"fluid":[0.5,-1,1]}}`))
	near(t, "thrust", r.Summary.Applied["fy"], gamma*h*h*b/2, 1e-9)
	near(t, "reaction", r.Summary.Reactions["fy"], -gamma*h*h*b/2, 1e-9)
	// the moment of the reactions at the foot: the thrust at h/3
	foot := 0.0
	for _, m := range r.Reactions["mx"] {
		foot += m // the nodes of the foot are at y = z = 0: only their moments
	}
	near(t, "moment at the foot", math.Abs(foot), gamma*b*h*h*h/6, 1e-6)

	// the fluid on the other side pushes the other way, whatever the normals
	_, other := solved(t, wall(b, h, 2, 6, `{"elements":"all","hydrostatic":{"level":3,"fluid":[0.5,1,1]}}`))
	near(t, "other side", other.Summary.Applied["fy"], -gamma*h*h*b/2, 1e-9)

	// the level at half height (on a row of nodes): the water below it only, of another weight
	_, half := solved(t, wall(b, h, 2, 6, `{"elements":"all","hydrostatic":{"level":1.5,"gamma":10000,"fluid":[0.5,-1,1]}}`))
	near(t, "half", half.Summary.Applied["fy"], 10000*1.5*1.5*b/2, 1e-9)
}

func TestHydrostaticErrors(t *testing.T) {
	for load, want := range map[string]string{
		`{"elements":"all","hydrostatic":{"fluid":[0,0,0]}}`:                      "level",
		`{"elements":"all","hydrostatic":{"level":1}}`:                            "fluid",
		`{"elements":"all","hydrostatic":{"level":1,"fluid":[0,0,0],"gamma":-1}}`: "gamma",
		`{"elements":"all","hydrostatic":{"level":1,"fluid":[0,0,0],"depth":2}}`:  "depth",
		`{"elements":"all","hydrostatic":{"level":1,"fluid":[0,0]}}`:              "fluid",
	} {
		var v any
		if err := json.Unmarshal([]byte(wall(1, 3, 1, 3, load)), &v); err != nil {
			t.Fatal(err)
		}
		if _, err := Parse(v); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: %v", load, err)
		}
	}
	// on a frame it is an error
	var v any
	_ = json.Unmarshal([]byte(`{"problem":"structural","elemType":"FRAME3D","nodes":[[0,0,0],[0,0,1]],"elements":[[0,1]],
"materials":{"m":{"E":1e9}},"sections":{"s":{"A":1,"Iy":1,"Iz":1,"J":1}},"supports":[{"nodes":0,"fix":"fixed"}],
"loads":[{"elements":"all","hydrostatic":{"level":1,"fluid":[1,0,0]}}]}`), &v)
	if _, err := Parse(v); err == nil || !strings.Contains(err.Error(), "only shells") {
		t.Error(err)
	}
}
