package function_library

import (
	"context"
	"strings"
	"testing"

	"github.com/osi4iot/fem_go_lib/fem"
)

// The sections of the scripts and the agents take the steel profiles of the catalogue of the library; the names are
// those of the skill fem-modelling.
func TestSteelProfiles(t *testing.T) {
	for _, name := range []string{"IPE 200", "IPE A 200", "IPE O 200", "IPN 200", "HEA 200", "HEAA 200", "HEB 200", "HEM 200", "UPN 200",
		"UPE 200", "L 100x100x10", "L 150x100x10", "CHS 168.3x8", "SHS 100x100x5", "RHS 200x100x8", "RHS 200x100x8 cold", "UB 457x191x67", "UC 254x254x89"} {
		if fem.FindSteelProfile(name) == nil {
			t.Errorf("%s is not in the catalogue", name)
		}
	}
	solve := func(profile string) error {
		_, err := fem.SolveJSON(context.Background(), []byte(`{"problem":"structural","mesh":{"frame":{"x":[4],"z":[2.5]}},"materials":{"m":"S275"},
			"sections":{"s":{"shape":{"profile":"`+profile+`"}}},"supports":[{"nodes":"base","fix":"fixed"}],"loads":[{"nodes":2,"fx":1000}]}`), fem.Options{})
		return err
	}
	if err := solve("HEB 200"); err != nil {
		t.Error(err)
	}
	if err := solve("HEB 210"); err == nil || !strings.Contains(err.Error(), "HEB 220") {
		t.Errorf("an unknown profile: %v", err)
	}
}
