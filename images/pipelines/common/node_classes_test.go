package common

import (
	"encoding/json"
	"os"
	"reflect"
	"testing"
)

// The table is that of docs/pipeline_node_classes.json, as in admin_api and the frontend.
func TestNodeClasses(t *testing.T) {
	data, err := os.ReadFile("../../../docs/pipeline_node_classes.json")
	if os.IsNotExist(err) {
		t.Skip("the documentation is not here")
	}
	if err != nil {
		t.Fatal(err)
	}
	var file struct {
		Nodes     map[string]NodeViewRule
		Functions map[string]any
		Cases     []struct {
			Type     string
			Settings map[string]any
			View     bool
		}
	}
	if err := json.Unmarshal(data, &file); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(file.Nodes, viewNodes) {
		t.Errorf("the nodes differ:\n%v\n%v", file.Nodes, viewNodes)
	}
	functions := map[string][]string{}
	for pkg, list := range file.Functions {
		if list == "*" {
			functions[pkg] = []string{"*"}
			continue
		}
		for _, name := range list.([]any) {
			functions[pkg] = append(functions[pkg], name.(string))
		}
	}
	if !reflect.DeepEqual(functions, ViewFunctions) {
		t.Errorf("the functions differ:\n%v\n%v", functions, ViewFunctions)
	}
	if len(file.Cases) == 0 {
		t.Error("no cases")
	}
	for _, c := range file.Cases {
		if problem := NodeViewProblem(c.Type, c.Settings); (problem == "") != c.View {
			t.Errorf("%s %v: %q, in a View tab: %v", c.Type, c.Settings, problem, c.View)
		}
	}
}
