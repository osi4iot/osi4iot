package common

import (
	"errors"
	"sync"
	"testing"
)

func TestRecovered(t *testing.T) {
	f := func() (err error) {
		defer Recovered(&err, nil, "test")
		_ = element(nil, 3) // a fault of the program
		return nil
	}
	var pe *PanicError
	if err := f(); !errors.As(err, &pe) || len(pe.Stack) == 0 {
		t.Fatalf("%v", err)
	}
	ok := func() (err error) {
		defer Recovered(&err, nil, "test")
		return errors.New("plain")
	}
	if err := ok(); err == nil || err.Error() != "plain" {
		t.Fatalf("%v", err)
	}
	// a goroutine that panics ends, the process goes on
	var wg sync.WaitGroup
	wg.Add(1)
	Go(nil, "test", func() {
		defer wg.Done()
		panic("boom")
	})
	wg.Wait()
}

// element is xs[i], out of range when the test wants a fault.
func element(xs []int, i int) int { return xs[i] }
