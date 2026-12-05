package nodes

import "testing"

func TestPromptSlideScopes(t *testing.T) {
	field := func(v any) func(string) (any, bool) {
		return func(name string) (any, bool) { return v, name == SlideField }
	}
	cases := map[string]string{"slide-1": "slide-1", "s1:Fr_a9": "s1:Fr_a9", "s1:a:b": "", "../x": ""}
	for in, want := range cases {
		if got := promptSlide(field(in), nil); got != want {
			t.Errorf("%q: got %q, want %q", in, got, want)
		}
	}
}

// A scene from the chat goes to the 3D Model panel in sight, also when it has no model yet (the viewer then sends no
// "slide", only "modelSlide")
func TestPromptModelSlide(t *testing.T) {
	none := func(string) (any, bool) { return nil, false }
	cases := []struct {
		viewer any
		want   string
	}{
		{map[string]any{"modelSlide": "s1"}, "s1"},
		{map[string]any{"modelSlide": "s1:Fr_2", "slide": "s0"}, "s1:Fr_2"},
		{map[string]any{"slide": "s0"}, "s0"},
		{map[string]any{"modelSlide": "../x", "slide": "s0"}, "s0"},
		{map[string]any{}, ""},
		{nil, ""},
	}
	for _, c := range cases {
		if got := promptModelSlide(none, c.viewer); got != c.want {
			t.Errorf("%v: got %q, want %q", c.viewer, got, c.want)
		}
	}
}
