package fem

import (
	"errors"
	"fmt"
	"strings"
	"testing"
)

// A panic in a call becomes an *InternalError, and the memory its scopes (also a call inside it) held goes back.
func TestCaughtPanic(t *testing.T) {
	root := &Budget{free: func() float64 { return 1e9 }}
	inner := func(b *Budget) (err error) {
		b = b.scoped()
		defer caught(&err, b)
		if _, err := b.take(300); err != nil {
			return err
		}
		_ = faultAt(nil, 3) // a fault of the program
		return nil
	}
	outer := func() (err error) {
		b := root.scoped()
		defer caught(&err, b)
		release, err := b.take(100)
		if err != nil {
			return err
		}
		defer release()
		if err := inner(b); err != nil {
			return err
		}
		return nil
	}
	err := outer()
	var ie *InternalError
	if !errors.As(err, &ie) || !strings.Contains(err.Error(), "index out of range") || len(ie.Stack) == 0 {
		t.Fatalf("%v", err)
	}
	if root.used != 0 {
		t.Errorf("%g bytes held", root.used)
	}
	// a release after the scope was dropped does nothing
	b := root.scoped()
	release, _ := b.take(50)
	b.drop()
	release()
	if root.used != 0 || b.used != 0 {
		t.Errorf("%g, %g bytes held", root.used, b.used)
	}
	// and a call that does not break gives back by its releases
	m, err := ParseJSON(fmt.Appendf(nil, `{"problem":"structural","elemType":"FRAME2D","nodes":[[0,0],[1,0]],"elements":[[0,1]],
		"materials":{"m":{"E":1}},"sections":{"s":{"A":1,"Iz":1}},"supports":[{"nodes":0,"fix":"fixed"}],"loads":[{"nodes":1,"fy":1}]}`))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Solve(t.Context(), m, Options{Budget: root}); err != nil {
		t.Fatal(err)
	}
	if root.used != 0 {
		t.Errorf("%g bytes held after a solution", root.used)
	}
}

// faultAt is xs[i], out of range when the test wants a fault.
func faultAt(xs []int, i int) int { return xs[i] }
