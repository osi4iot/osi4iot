package flows_manager

import (
	"strings"
	"testing"

	"pipelines/common"
)

func TestFemResultsParquetPrefix(t *testing.T) {
	cases := map[string]string{
		"":         "org_data/org_1/group_2/digitalTwin_3/femResParquet",
		"slide-1":  "org_data/org_1/group_2/digitalTwin_3/slides/slide-1/femResParquet",
		"s1:Fr_a9": "org_data/org_1/group_2/digitalTwin_3/slides/s1/frames/Fr_a9/femResParquet",
	}
	for scope, want := range cases {
		if got := femResultsParquetPrefix("1", "2", "3", scope, ""); got != want {
			t.Errorf("scope %q: got %q, want %q", scope, got, want)
		}
	}
	// those of a FEM model of the slide
	if got := femResultsParquetPrefix("1", "2", "3", "s1:Fr_a9", "portico"); got != "org_data/org_1/group_2/digitalTwin_3/slides/s1/frames/Fr_a9/femModels/portico/femResParquet" {
		t.Error(got)
	}
}

func TestFemSources(t *testing.T) {
	m := common.SlideModel{SlideId: "s1", FemResults: 2, FemModels: []common.FemModelInfo{
		{Name: "fem", FemResults: 1}, {Name: "seccion_A", FemResults: 0}, {Name: "portico", FemResults: 3}, {Name: "../x", FemResults: 1}, {Name: "secciones--A", FemResults: 1},
	}}
	if got := strings.Join(femSources(m), ","); got != ",fem,portico" {
		t.Errorf("%q", got)
	}
	if got := femModelOf(map[string]any{"femModel": "portico"}); got != "portico" {
		t.Error(got)
	}
	if got := femModelOf(map[string]any{"femModel": "a/b"}) + femModelOf(map[string]any{}); got != "" {
		t.Error(got)
	}
}

func TestKeepFemResultsObject(t *testing.T) {
	for name, want := range map[string]bool{
		"manifest.json":                             true,
		"metadata.json":                             false, // of the older format
		"set_new/nodal_states_0001-0003.parquet":    true,
		"set_old/elem_results_0000-0003.parquet":    true,
		"set_older/nodal_results_0000-0003.parquet": false,
		"mesh_0.parquet":                            false, // of the older format
	} {
		if got := keepFemResultsObject(name, "set_new", "set_old"); got != want {
			t.Errorf("%s: %v", name, got)
		}
	}
	// the one replaced was of the older format
	if keepFemResultsObject("mesh_0.parquet", "set_new", "") {
		t.Error("the files of the older format stay")
	}
}

// the 3D model of the user is not replaced with that of the results of GiD
func TestReplacesModel(t *testing.T) {
	const name = "gid_0123456789ab.glb"
	for current, want := range map[string]bool{".": true, "gid_ba9876543210.glb": true, name: false, "frame.glb": false, "gid_mine.glb": false} {
		if got := replacesModel(current, name); got != want {
			t.Errorf("%q: %v, want %v", current, got, want)
		}
	}
}
