package duckdb

import (
	"strings"
	"testing"
)

// The query of an S3Storage node only reads the folders of its asset: not other files, nor the time series database.
func TestQueryReadsOnlyItsFolders(t *testing.T) {
	for _, q := range []string{
		"SELECT * FROM s3_storage('telemetry') WHERE timestamp >= $__timeFun('now-7d') ORDER BY timestamp",
		"SELECT a.x FROM s3_storage('a') a JOIN s3_storage('b') b ON a.id = b.id WHERE a.x > $min",
		"SELECT * FROM s3_storage('a') UNION ALL SELECT * FROM s3_storage('b')",
		"SELECT a.x, u.v FROM s3_storage('a') a, unnest(a.list) AS u(v)",
	} {
		if err := ValidateQuery(q); err != nil {
			t.Errorf("%s: %v", q, err)
		}
	}
	for _, q := range []string{
		"SELECT * FROM s3_storage('a'), read_text('/etc/passwd')",
		"SELECT * FROM s3_storage('a') UNION ALL SELECT * FROM read_parquet('s3://bucket/org_data/org_2/*')",
		"SELECT (SELECT content FROM read_text('/x')) FROM s3_storage('a')",
		"SELECT * FROM s3_storage('a') ORDER BY (SELECT content FROM read_text('/x'))",
		"SELECT * FROM s3_storage('a'), postgres_query('tsdb', 'select 1')",
		"SELECT * FROM s3_storage('a'), duckdb_settings()",
		"SELECT * FROM s3_storage('a'), query('select 1')",
		`SELECT * FROM s3_storage('a'), "s3://bucket/x.parquet"`,
		"SELECT * FROM s3_storage('a'), tsdb.iot_data.assetstate",
		"SELECT * FROM s3_storage('a') ORDER BY getenv('X')",
	} {
		if err := ValidateQuery(q); err == nil {
			t.Errorf("it is allowed: %s", q)
		} else if strings.Contains(err.Error(), "invalid SQL") {
			t.Errorf("%s: %v", q, err)
		}
	}
}
