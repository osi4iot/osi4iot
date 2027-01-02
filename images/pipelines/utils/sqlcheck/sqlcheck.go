// Package sqlcheck looks for what a query written in a pipeline may not read. The query runs with the access of the
// platform, so it may only name the source that its node gives it.
package sqlcheck

import (
	"fmt"
	"slices"
	"strings"

	pg_query "github.com/pganalyze/pg_query_go/v5"
	"google.golang.org/protobuf/reflect/protoreflect"
)

// functions that run another query, or read files, other servers, the settings or the large objects
var forbiddenPrefixes = []string{"pg_", "lo_", "dblink", "postgres_", "read_", "duckdb_", "pragma_"}

var forbiddenFunctions = []string{"ts_stat", "ts_rewrite", "current_setting", "set_config", "getenv", "query", "query_table",
	"which_secret", "glob", "sniff_csv", "parquet_scan"}

func forbidden(name string) bool {
	if name == "pg_typeof" {
		return false
	}
	return slices.Contains(forbiddenFunctions, name) || strings.Contains(name, "_to_xml") ||
		slices.ContainsFunc(forbiddenPrefixes, func(prefix string) bool { return strings.HasPrefix(name, prefix) })
}

// Problem goes through the whole query, wherever it has a table or a function (in a UNION, a subquery, a column, an ORDER
// BY…): a table must be source, without a schema, and what is called in a FROM one of rowFunctions.
func Problem(result *pg_query.ParseResult, source string, rowFunctions []string) error {
	return walk(result.ProtoReflect(), source, rowFunctions)
}

func walk(m protoreflect.Message, source string, rowFunctions []string) error {
	switch n := m.Interface().(type) {
	case *pg_query.RangeVar:
		if n.Relname != source || n.Schemaname != "" || n.Catalogname != "" {
			return fmt.Errorf("table '%s' is not allowed", n.Relname)
		}
	case *pg_query.RangeFunction:
		for _, name := range calledIn(n) {
			if !slices.Contains(rowFunctions, name) {
				return fmt.Errorf("the function '%s' is not allowed in a FROM", name)
			}
		}
	case *pg_query.FuncCall:
		if name := nameOf(n); forbidden(name) {
			return fmt.Errorf("the function '%s' is not allowed", name)
		}
	}
	var problem error
	m.Range(func(field protoreflect.FieldDescriptor, v protoreflect.Value) bool {
		if field.Message() == nil {
			return true
		}
		if field.IsList() {
			for i := 0; i < v.List().Len() && problem == nil; i++ {
				problem = walk(v.List().Get(i).Message(), source, rowFunctions)
			}
		} else {
			problem = walk(v.Message(), source, rowFunctions)
		}
		return problem == nil
	})
	return problem
}

// the functions of a FROM: each one comes in a list, with its columns. What is not a call has no name, and is not allowed
func calledIn(n *pg_query.RangeFunction) []string {
	var names []string
	for _, f := range n.Functions {
		name := ""
		if items := f.GetList().GetItems(); len(items) > 0 {
			name = nameOf(items[0].GetFuncCall())
		}
		names = append(names, name)
	}
	return names
}

func nameOf(call *pg_query.FuncCall) string {
	parts := call.GetFuncname()
	if len(parts) == 0 {
		return ""
	}
	return strings.ToLower(parts[len(parts)-1].GetString_().GetSval())
}
