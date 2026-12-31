package duckdb

import (
	"context"
	"database/sql"
	"testing"

	_ "github.com/duckdb/duckdb-go/v2"
)

// A query of a Read node cannot write, whatever its text; the connection goes back to the pool as it was.
func TestReadOnly(t *testing.T) {
	db, err := sql.Open("duckdb", "")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	ctx := context.Background()
	if _, err := db.ExecContext(ctx, "CREATE TABLE a AS SELECT 1 AS x"); err != nil {
		t.Fatal(err)
	}
	for _, query := range []string{"INSERT INTO a VALUES (2)", "DELETE FROM a", "CREATE TABLE b (x INTEGER)"} {
		if _, err := queryReadOnly(ctx, db, query, nil); err == nil {
			t.Errorf("%s: no error", query)
		}
	}
	rows, err := queryReadOnly(ctx, db, "SELECT x + ? AS y FROM a", []any{1})
	if err != nil || len(rows) != 1 {
		t.Fatalf("%v, %v", rows, err)
	}
	if _, err := db.ExecContext(ctx, "INSERT INTO a VALUES (2)"); err != nil {
		t.Errorf("the connection is still read-only: %v", err)
	}
}
