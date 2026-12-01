package fem

import (
	"errors"
	"reflect"
)

const maxDepth = 40

func reflectValue(v any) reflect.Value { return reflect.ValueOf(v) }

func plain(v reflect.Value, depth int) (any, error) {
	if depth > maxDepth {
		return nil, errors.New("the model is too deep, or refers to itself")
	}
	if !v.IsValid() {
		return nil, nil
	}
	switch v.Kind() {
	case reflect.Interface, reflect.Pointer:
		if v.IsNil() {
			return nil, nil
		}
		return plain(v.Elem(), depth+1)
	case reflect.Bool:
		return v.Bool(), nil
	case reflect.String:
		return v.String(), nil
	case reflect.Float32, reflect.Float64:
		return v.Float(), nil
	case reflect.Int, reflect.Int8, reflect.Int16, reflect.Int32, reflect.Int64:
		return float64(v.Int()), nil
	case reflect.Uint, reflect.Uint8, reflect.Uint16, reflect.Uint32, reflect.Uint64:
		return float64(v.Uint()), nil
	case reflect.Slice, reflect.Array:
		if v.Kind() == reflect.Slice && v.IsNil() {
			return nil, nil
		}
		out := make([]any, v.Len())
		for i := range out {
			x, err := plain(v.Index(i), depth+1)
			if err != nil {
				return nil, err
			}
			out[i] = x
		}
		return out, nil
	case reflect.Map:
		if v.Type().Key().Kind() != reflect.String {
			break
		}
		out := make(map[string]any, v.Len())
		for it := v.MapRange(); it.Next(); {
			x, err := plain(it.Value(), depth+1)
			if err != nil {
				return nil, err
			}
			if x != nil { // undefined is as if it were not there
				out[it.Key().String()] = x
			}
		}
		return out, nil
	}
	return nil, errors.New("the model must only have numbers, strings, booleans, arrays and objects (not " + v.Type().String() + ")")
}
