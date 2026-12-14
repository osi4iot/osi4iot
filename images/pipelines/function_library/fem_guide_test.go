package function_library

import (
	"context"
	"math"
	"os"
	"regexp"
	"testing"

	"github.com/dop251/goja"

	"pipelines/common"
)

var guideBlock = regexp.MustCompile("(?s)```js\n(.*?)```")

// Every script of fem/GUIDE.md runs, and its checks are true.
func TestFemGuide(t *testing.T) {
	data, err := os.ReadFile("../fem/GUIDE.md")
	if err != nil {
		t.Fatal(err)
	}
	blocks := guideBlock.FindAllStringSubmatch(string(data), -1)
	if len(blocks) < 15 {
		t.Fatalf("%d scripts", len(blocks))
	}
	for i, b := range blocks {
		vm := goja.New()
		f := NewFem(femNode{}, nil)
		states := map[string][]byte{}
		f.slideState = func(_ context.Context, target slideTarget, change func(*slideModelState) bool) error {
			key := target.Scope + "|" + target.Fem
			next, write, err := changeSlideState(states[key], change)
			if write {
				states[key] = next
			}
			return err
		}
		f.putSlide = func(context.Context, slideTarget, common.SlideFemFiles) (bool, error) { return true, nil }
		f.notifySlide = func(slideTarget, string, map[string]any) error { return nil }
		f.listSlide = func(context.Context, string) ([]string, error) { return nil, nil }
		_ = vm.Set("Go", func() map[string]any {
			return map[string]any{"All": func() map[string]any { return map[string]any{"fem": f} }}
		})
		checks := 0
		_ = vm.Set("check", func(got, want float64, tol ...float64) {
			checks++
			rel := 1e-6
			if len(tol) > 0 && tol[0] > 0 {
				rel = tol[0]
			}
			if !(math.Abs(got-want) <= rel*math.Abs(want)) {
				t.Errorf("script %d, check %d: %g, want %g", i+1, checks, got, want)
			}
		})
		_ = vm.Set("checkTrue", func(ok bool) {
			checks++
			if !ok {
				t.Errorf("script %d, check %d is false", i+1, checks)
			}
		})
		if _, err := vm.RunString("(() => {" + b[1] + "})()"); err != nil {
			t.Errorf("script %d: %v", i+1, err)
		}
		if checks == 0 {
			t.Errorf("script %d checks nothing", i+1)
		}
	}
}
