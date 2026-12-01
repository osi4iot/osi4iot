package fem

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"strings"
)

// FieldError is a mistake in the model, with the path of the field that has it.
type FieldError struct {
	Path    string `json:"path"`
	Message string `json:"message"`
}

// ValidationError collects every mistake found in a model.
type ValidationError struct {
	Errors []FieldError `json:"errors"`
}

func (e *ValidationError) Error() string {
	lines := make([]string, len(e.Errors))
	for i, f := range e.Errors {
		lines[i] = f.Path + ": " + f.Message
	}
	return "invalid FEM model:\n" + strings.Join(lines, "\n")
}

// maxErrors bounds the list of a model that is wrong everywhere.
const maxErrors = 50

type errorList struct{ list []FieldError }

func (l *errorList) add(path, format string, args ...any) {
	if len(l.list) < maxErrors {
		l.list = append(l.list, FieldError{path, fmt.Sprintf(format, args...)})
	}
}

func (l *errorList) err() error {
	if len(l.list) == 0 {
		return nil
	}
	return &ValidationError{Errors: l.list}
}

// object reads a JSON object strictly: the keys nobody asked for are errors.
type object struct {
	path string
	m    map[string]any
	used map[string]bool
	e    *errorList
}

func newObject(path string, v any, e *errorList) *object {
	m, ok := v.(map[string]any)
	if !ok {
		e.add(path, "must be an object")
		m = nil
	}
	return &object{path: path, m: m, used: map[string]bool{}, e: e}
}

func (o *object) at(key string) string {
	if o.path == "" {
		return key
	}
	return o.path + "." + key
}

func (o *object) has(key string) bool {
	v, ok := o.m[key]
	return ok && v != nil
}

func (o *object) get(key string) any {
	o.used[key] = true
	return o.m[key]
}

func (o *object) fail(key, format string, args ...any) { o.e.add(o.at(key), format, args...) }

// num reads a number; the second value tells whether it is there.
func (o *object) num(key string) (float64, bool) {
	if !o.has(key) {
		o.used[key] = true
		return 0, false
	}
	v, ok := toNumber(o.get(key))
	if !ok {
		o.fail(key, "must be a finite number")
	}
	return v, ok
}

func (o *object) numOr(key string, def float64) float64 {
	if v, ok := o.num(key); ok {
		return v
	}
	return def
}

func (o *object) integer(key string, def, min, max int) int {
	v, ok := o.num(key)
	if !ok {
		return def
	}
	if v != math.Trunc(v) || v < float64(min) || v > float64(max) {
		o.fail(key, "must be an integer between %d and %d", min, max)
		return def
	}
	return int(v)
}

func (o *object) str(key string) string {
	if !o.has(key) {
		o.used[key] = true
		return ""
	}
	s, ok := o.get(key).(string)
	if !ok {
		o.fail(key, "must be a string")
	}
	return s
}

func (o *object) oneOf(key, def string, options ...string) string {
	s := o.str(key)
	if s == "" {
		return def
	}
	for _, x := range options {
		if s == x {
			return s
		}
	}
	o.fail(key, "%q is not one of %s", s, strings.Join(options, ", "))
	return def
}

func (o *object) array(key string) []any {
	if !o.has(key) {
		o.used[key] = true
		return nil
	}
	a, ok := o.get(key).([]any)
	if !ok {
		o.fail(key, "must be an array")
	}
	return a
}

func (o *object) vector(key string, sizes ...int) []float64 {
	if !o.has(key) {
		o.used[key] = true
		return nil
	}
	v, ok := toVector(o.get(key))
	if ok {
		for _, n := range sizes {
			if len(v) == n {
				return v
			}
		}
	}
	o.fail(key, "must be an array of %s numbers", strings.Trim(strings.Join(strings.Fields(fmt.Sprint(sizes)), " or "), "[]"))
	return nil
}

// objects calls f for each object of an array.
func (o *object) objects(key string, f func(*object)) {
	for i, v := range o.array(key) {
		before := len(o.e.list)
		c := newObject(fmt.Sprintf("%s[%d]", o.at(key), i), v, o.e)
		if len(o.e.list) == before {
			f(c)
			c.done()
		}
	}
}

// done reports the keys that were not read.
func (o *object) done() {
	var extra []string
	for k := range o.m {
		if !o.used[k] {
			extra = append(extra, k)
		}
	}
	sort.Strings(extra)
	for _, k := range extra {
		o.fail(k, "unknown key, or one that does not apply here")
	}
}

func toNumber(v any) (float64, bool) {
	switch x := v.(type) {
	case float64:
		return x, !math.IsNaN(x) && !math.IsInf(x, 0)
	case int:
		return float64(x), true
	case int64:
		return float64(x), true
	}
	return 0, false
}

func toVector(v any) ([]float64, bool) {
	a, ok := v.([]any)
	if !ok {
		return nil, false
	}
	out := make([]float64, len(a))
	for i, x := range a {
		if out[i], ok = toNumber(x); !ok {
			return nil, false
		}
	}
	return out, true
}

func toIndex(v any) (int, bool) {
	x, ok := toNumber(v)
	if !ok || x != math.Trunc(x) || math.Abs(x) > 1e9 {
		return 0, false
	}
	return int(x), true
}

func decodeJSON(data []byte) (any, error) {
	d := json.NewDecoder(bytes.NewReader(data))
	var v any
	if err := d.Decode(&v); err != nil {
		return nil, &ValidationError{[]FieldError{{"model", "invalid JSON: " + err.Error()}}}
	}
	if d.More() {
		return nil, &ValidationError{[]FieldError{{"model", "invalid JSON: data after the model"}}}
	}
	return v, nil
}
