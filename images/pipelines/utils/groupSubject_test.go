package utils

import (
	"encoding/json"
	"os"
	"testing"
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
