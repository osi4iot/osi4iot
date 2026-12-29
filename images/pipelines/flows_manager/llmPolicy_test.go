package flows_manager

import "testing"

func TestHasLlmNodes(t *testing.T) {
	for data, want := range map[string]bool{
		"":                                       false,
		"no json":                                false,
		`[{"type":"Listen"}]`:                    false,
		`[{"type":"Listen"},{"type":"AiAgent"}]`: true,
	} {
		if got := hasLlmNodes(data); got != want {
			t.Errorf("%s: %v", data, got)
		}
	}
}
