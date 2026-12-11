package fem

import (
	"fmt"
	"reflect"
	"strings"
)

// Picking the parts of a result
//
// A script that solves a model many times (a curve, a convergence study)
// usually reads a few fields of each result: the deflection of a node, a
// reaction. Handing the whole result to the script costs as much as solving
// it, so fem.Solve(model, {results: [...]}) gives only the parts named, by
// the keys of the result's JSON joined by dots ("nodes.uz", "reactions",
// "elements.extremes"). The descriptive keys (problem, analysis, sizes,
// timeMs, warnings) always come.

// alwaysPicked are the keys of a Result that every pick keeps: small, and
// they tell what was solved and what went wrong.
var alwaysPicked = []string{"problem", "analysis", "elemType", "dofs", "freeDofs", "solver", "profile", "timeMs", "warnings"}

// whole marks a value of a pick that was asked as a whole: a longer path
// under it adds nothing.
type whole struct{ v any }

// PickResult returns the parts of r named in paths, as nested maps whose
// leaves are the values of the result. A part that the result does not
// have (the springReactions of a model without springs, nodes.sxx of a
// frame) is left out, as it is in the full result; a key that no result
// has is a mistake, with its index in paths.
func PickResult(r *Result, paths []string) (_ map[string]any, err error) {
	defer caught(&err, nil)
	if r == nil {
		return nil, nil
	}
	var wrong []FieldError
	tree := map[string]any{}
	root := reflect.ValueOf(r)
	for _, k := range alwaysPicked {
		if v, ok, _ := walk(root, []string{k}); ok {
			tree[k] = whole{v}
		}
	}
	for i, p := range paths {
		parts := strings.Split(p, ".")
		v, ok, err := walk(root, parts)
		if err != nil {
			wrong = append(wrong, FieldError{Path: fmt.Sprintf("results[%d]", i), Message: err.Error()})
			continue
		}
		if ok {
			put(tree, parts, v)
		}
	}
	if len(wrong) > 0 {
		return nil, &ValidationError{Errors: wrong}
	}
	return unwrap(tree), nil
}

// walk follows a path of JSON keys from v. ok is false when the result has
// no value there; err when no result could have one.
func walk(v reflect.Value, parts []string) (any, bool, error) {
	for i, key := range parts {
		for v.Kind() == reflect.Pointer || v.Kind() == reflect.Interface {
			if v.IsNil() {
				return nil, false, nil
			}
			v = v.Elem()
		}
		where := strings.Join(parts[:i], ".")
		switch v.Kind() {
		case reflect.Struct:
			f, found := fieldByJSON(v.Type(), key)
			if !found {
				return nil, false, fmt.Errorf("%q: the result has no %q%s (it has %s)", strings.Join(parts, "."), key, under(where), strings.Join(jsonKeys(v.Type()), ", "))
			}
			v = v.FieldByIndex(f.Index)
		case reflect.Map:
			if v.Type().Key().Kind() != reflect.String {
				return nil, false, fmt.Errorf("%q: %s cannot be divided", strings.Join(parts, "."), where)
			}
			v = v.MapIndex(reflect.ValueOf(key).Convert(v.Type().Key()))
			if !v.IsValid() {
				return nil, false, nil
			}
		default:
			if key == "" {
				return nil, false, fmt.Errorf("%q: an empty key", strings.Join(parts, "."))
			}
			return nil, false, fmt.Errorf("%q: %s is a list or a number, not divided by keys: ask for %s", strings.Join(parts, "."), where, where)
		}
	}
	if v.IsZero() && (v.Kind() == reflect.Pointer || v.Kind() == reflect.Map || v.Kind() == reflect.Slice || v.Kind() == reflect.Interface) {
		return nil, false, nil
	}
	return v.Interface(), true, nil
}

func under(where string) string {
	if where == "" {
		return ""
	}
	return " in " + where
}

// fieldByJSON finds the field of t whose JSON key is key.
func fieldByJSON(t reflect.Type, key string) (reflect.StructField, bool) {
	for f := range t.Fields() {
		if name, _, _ := strings.Cut(f.Tag.Get("json"), ","); name == key && f.IsExported() {
			return f, true
		}
	}
	return reflect.StructField{}, false
}

// jsonKeys lists the JSON keys of a struct type.
func jsonKeys(t reflect.Type) []string {
	var keys []string
	for f := range t.Fields() {
		if name, _, _ := strings.Cut(f.Tag.Get("json"), ","); name != "" && name != "-" && f.IsExported() {
			keys = append(keys, name)
		}
	}
	return keys
}

// put places v at parts in the tree. A part asked as a whole wins over the
// longer paths under it, whichever comes first.
func put(tree map[string]any, parts []string, v any) {
	for i, key := range parts {
		if i == len(parts)-1 {
			tree[key] = whole{v}
			return
		}
		switch next := tree[key].(type) {
		case whole:
			return
		case map[string]any:
			tree = next
		default:
			m := map[string]any{}
			tree[key] = m
			tree = m
		}
	}
}

func unwrap(tree map[string]any) map[string]any {
	out := make(map[string]any, len(tree))
	for k, v := range tree {
		switch x := v.(type) {
		case whole:
			out[k] = x.v
		case map[string]any:
			out[k] = unwrap(x)
		}
	}
	return out
}
