package femjson

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func TestPlaceholder(t *testing.T) {
	for text, want := range map[string]string{
		"dev2pdb_1.cyclesPerHour|0":      "dev2pdb_1 [cyclesPerHour] 0 true",
		" payload.sensors.*.t ":          "payload [sensors * t] <nil> false",
		"dtm2pdb_2/power/dc.v~1x|[1, 2]": "dtm2pdb_2 [power dc.v/x] [1 2] true",
		"sim2dtm|steel":                  "sim2dtm [] steel true",
		"sim2dtm.load| \"a|b\" ":         "sim2dtm [load] a|b true",
	} {
		p, err := parsePlaceholder(text)
		if err != nil {
			t.Fatalf("%q: %v", text, err)
		}
		if got := fmt.Sprintf("%s %v %v %v", p.Source, p.Path, p.Default, p.HasDefault); got != want {
			t.Errorf("%q: %s, want %s", text, got, want)
		}
	}
	for _, bad := range []string{"", "1abc.x", "payload..x", ".x"} {
		if _, err := parsePlaceholder(bad); err == nil {
			t.Errorf("%q: no error", bad)
		}
	}
}

func TestRender(t *testing.T) {
	values := map[string]any{
		"payload":   map[string]any{"id": "A-7", "flag": true},
		"dev2pdb_1": map[string]any{"load": 1500.0, "sensors": []any{map[string]any{"t": 20.0}, map[string]any{"t": 22.5}}},
		"dtm2pdb_2": map[string]any{"power": map[string]any{"dc.v": 48.0}},
	}
	template := `{
		"name": "case {{payload.id}} at {{dev2pdb_1.load}} N",
		"q": "{{dev2pdb_1.load|0}}",
		"bare": {{dev2pdb_1.load}},
		"temps": "{{dev2pdb_1.sensors.*.t}}",
		"second": {{dev2pdb_1.sensors.1.t}},
		"v": "{{dtm2pdb_2/power/dc.v}}",
		"missing": "{{dev2pdb_1.nothing|-1}}",
		"quiet": "{{dev2pdb_9.x|none}}",
		"flag": "{{payload.flag}}",
		"text": "a \"quoted\" {{payload.id}}"
	}`
	model, err := Render(template, values)
	if err != nil {
		t.Fatal(err)
	}
	got, _ := json.Marshal(model)
	want := `{"bare":1500,"flag":true,"missing":-1,"name":"case A-7 at 1500 N","q":1500,"quiet":"none","second":22.5,"temps":[20,22.5],"text":"a \"quoted\" A-7","v":48}`
	if string(got) != want {
		t.Errorf("got  %s\nwant %s", got, want)
	}
	for template, wantErr := range map[string]string{
		`{"q": {{dev2pdb_3.load}}}`:  "dev2pdb_3 has sent nothing yet",
		`{"q": {{dev2pdb_1.other}}}`: "has no such field",
		`{"q": {{dev2pdb_1.load}}`:   "not a JSON object",
		`{"q": {{dev2pdb_1.load}`:    "without its }}",
		`[{{dev2pdb_1.load}}]`:       "not a JSON object",
	} {
		if _, err := Render(template, values); err == nil || !strings.Contains(err.Error(), wantErr) {
			t.Errorf("%s: %v, want %q", template, err, wantErr)
		}
	}
}

func TestCheck(t *testing.T) {
	known := func(ref string) error {
		if ref == "dev2pdb_1" || ref == "sim2dtm" {
			return nil
		}
		return fmt.Errorf("topic %q not found in the digital twin", ref)
	}
	refs, err := Check(`{"a": {{dev2pdb_1.x}}, "b": "{{sim2dtm.y|2}}", "c": "{{dev2pdb_1.z}}", "d": {{payload.w|1}}}`, known)
	if err != nil || fmt.Sprint(refs) != "[dev2pdb_1 sim2dtm]" {
		t.Errorf("%v %v", refs, err)
	}
	for template, wantErr := range map[string]string{
		"   ":                        "empty",
		`{"a": {{dev2pdb_7.x}}}`:     "not found",
		`{"a": {{dev2pdb_1.x}}`:      "not a JSON object",
		`{"a": {{dev2pdb_1.x|1}}, }`: "not a JSON object",
	} {
		if _, err := Check(template, known); err == nil || !strings.Contains(err.Error(), wantErr) {
			t.Errorf("%q: %v, want %q", template, err, wantErr)
		}
	}
}
