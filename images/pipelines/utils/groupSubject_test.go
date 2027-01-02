package utils

import (
	"encoding/json"
	"os"
	"testing"

	"pipelines/common"
)

// The cases are those of docs/pipeline_subjects.json, as in admin_api.
func TestGroupSubjects(t *testing.T) {
	data, err := os.ReadFile("../../../docs/pipeline_subjects.json")
	if os.IsNotExist(err) {
		t.Skip("the documentation is not here")
	}
	if err != nil {
		t.Fatal(err)
	}
	var file struct {
		Cases []struct {
			Subject         string
			AdminGroup      bool
			Listen, Publish bool
		}
	}
	if err := json.Unmarshal(data, &file); err != nil || len(file.Cases) < 20 {
		t.Fatal(err, len(file.Cases))
	}
	for _, c := range file.Cases {
		for publish, want := range map[bool]bool{false: c.Listen, true: c.Publish} {
			if err := GroupSubjectProblem(c.Subject, "g1", c.AdminGroup, publish); (err == nil) != want {
				t.Errorf("%q publish %v admin %v: %v", c.Subject, publish, c.AdminGroup, err)
			}
		}
	}
	if GroupSubjectProblem("dev2pdb.Group_.Topic_a", "", false, false) == nil {
		t.Error("a group without its uid has no subjects")
	}
	for subject, want := range map[string]bool{"_INBOX.abc.1": true, "_INBOX_U_eva.abc": true, "test.Group_g1.x": true, "dtm2dev.Group_g2.Topic_a": false, "$JS.API.x": false} {
		if ReplySubjectAllowed(subject, "g1") != want {
			t.Errorf("reply to %s", subject)
		}
	}
}

// A tab limited to the asset of its digital twin: what it reaches of its own group.
func TestLimitedSubjects(t *testing.T) {
	reach := common.ReachOf([]string{"root", "pump"}, []string{"t1", "t2"})
	reach.RootAssetUid = "root"
	for subject, want := range map[string]bool{
		"dev2pdb.Group_g1.Topic_t1":       true,
		"dtm2dev.Group_g1.Topic_t2":       true,
		"dev2pdb.Group_g1.Topic_t3":       false,
		"dev2pdb.Group_g1.*":              false,
		"dev2pdb.Group_g1.>":              false,
		"assetstate.Group_g1.Asset_pump":  true,
		"assetstate.Group_g1.Asset_other": false,
		"assetstate.Group_g1.>":           false,
		"assetgraph.Group_g1":             false,
		"femjob.Group_g1.Twin_7.*":        true,
		"femjob.Group_g1.Twin_8.*":        false,
		"femjob.Group_g1.>":               false,
		"test.Group_g1":                   false,
		"test.Group_g1.boiler":            false,
		"test.Group_g1.>":                 false,
		"test.Group_g1.Asset_root.x":      true,
		"test.Group_g1.Asset_root.>":      true,
		"test.Group_g1.Asset_pump":        false,
		"test.Group_g1.Topic_t1":          false,
		"system.observability.logs":       false,
	} {
		if err := LimitedSubjectProblem(subject, "7", reach); (err == nil) != want {
			t.Errorf("%s: %v", subject, err)
		}
		if err := LimitedSubjectProblem(subject, "7", nil); err != nil {
			t.Errorf("%s, in a tab that is not limited: %v", subject, err)
		}
	}
}
