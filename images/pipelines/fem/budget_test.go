package fem

import (
	"context"
	"testing"
)

func TestBudget(t *testing.T) {
	b := &Budget{free: func() float64 { return 4000 }}
	one, err := b.take(600)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := b.take(600); err == nil {
		t.Error("over the budget")
	}
	one()
	two, err := b.take(1000)
	if err != nil {
		t.Error(err)
	}
	two()
	// Solving gives back what it takes, also when it fails.
	b = NewBudget()
	if free := b.free(); free < 1<<20 {
		t.Errorf("free memory: %g", free)
	}
	for _, text := range []string{plate(10), beam(`[]`, `[]`, "")} {
		m, err := ParseJSON([]byte(text))
		if err != nil {
			t.Fatal(err)
		}
		_, _ = Solve(context.Background(), m, Options{Budget: b})
		if b.used != 0 {
			t.Errorf("%g bytes were not given back", b.used)
		}
	}
	m, _ := ParseJSON([]byte(plate(10)))
	if _, err := Solve(context.Background(), m, Options{Budget: &Budget{free: func() float64 { return 10 }}}); err == nil {
		t.Error("no memory")
	}
}
