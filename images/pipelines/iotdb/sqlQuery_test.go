package iotdb

import (
	"strings"
	"testing"
)

// The query of an IoTDb node only reads the table of its group, wherever it names another one.
func TestQueryReadsOnlyItsTable(t *testing.T) {
	good := []string{
		"SELECT * FROM iot_table WHERE topic = $__topicFun('dev2pdb_1') ORDER BY timestamp DESC LIMIT 10",
		"SELECT time_bucket('1 hour', timestamp) AS t, avg((payload->>'x')::float) FROM iot_table WHERE timestamp > $__timeFun('now-1h') GROUP BY t ORDER BY t",
		"SELECT a.timestamp, v.value FROM iot_table a, jsonb_array_elements(a.payload->'x') AS v WHERE a.timestamp > $from",
		"SELECT * FROM iot_table UNION ALL SELECT * FROM (SELECT * FROM iot_table) b",
		"SELECT (SELECT max(timestamp) FROM iot_table), pg_typeof(1)",
		"SELECT g FROM generate_series(1, 3) g",
	}
	for _, q := range good {
		if _, err := ValidateAndResolveQuery(q, "iot_datasource.Table_x"); err != nil {
			t.Errorf("%s: %v", q, err)
		}
	}
	other := `iot_datasource."Table_other"`
	bad := []string{
		"SELECT * FROM " + other,
		"SELECT * FROM iot_table UNION SELECT * FROM " + other,
		"SELECT (SELECT max(timestamp) FROM " + other + ") FROM iot_table",
		"SELECT * FROM iot_table ORDER BY (SELECT 1 FROM " + other + ")",
		"SELECT * FROM iot_table a JOIN iot_table b ON EXISTS (SELECT 1 FROM " + other + ")",
		"SELECT CASE WHEN EXISTS (SELECT 1 FROM " + other + ") THEN 1 END FROM iot_table",
		"SELECT * FROM other.iot_table",
		"WITH x AS (DELETE FROM iot_data.assetstate RETURNING 1) SELECT * FROM iot_table",
		"SELECT query_to_xml('select * from x', true, true, '') FROM iot_table",
		"SELECT * FROM iot_table, pg_read_file('/etc/passwd')",
		"SELECT pg_catalog.pg_read_file('/etc/passwd')",
		"SELECT current_setting('x')",
		"SELECT * FROM iot_table, dblink('x', 'y') AS t(a int)",
		"SELECT 1; SELECT 2",
		"DELETE FROM iot_table",
	}
	for _, q := range bad {
		if _, err := ValidateAndResolveQuery(q, "iot_datasource.Table_x"); err == nil {
			t.Errorf("it is allowed: %s", q)
		} else if strings.Contains(err.Error(), "invalid SQL") {
			t.Errorf("%s: %v", q, err)
		}
	}
}

// In a limited tab, the table of the query has only the rows of the topics of its asset.
func TestLimitQuery(t *testing.T) {
	got, err := LimitQuery("SELECT * FROM iot_table WHERE topic = $__topicFun('dev2pdb_1') ORDER BY timestamp -- the last\n", "iot_datasource.Table_x", []string{"a", "b"})
	if err != nil {
		t.Fatal(err)
	}
	want := "WITH iot_table AS NOT MATERIALIZED (SELECT * FROM iot_datasource.Table_x WHERE topic IN ('Topic_a', 'Topic_b')) " +
		"SELECT * FROM (SELECT * FROM iot_table WHERE topic = $__topicFun('dev2pdb_1') ORDER BY timestamp -- the last\n) AS limited_query"
	if got != want {
		t.Errorf("%s", got)
	}
	if got, err := LimitQuery("SELECT 1 FROM iot_table", "x", nil); err != nil || !strings.Contains(got, "WHERE false)") {
		t.Errorf("without topics: %s %v", got, err)
	}
	for _, uid := range []string{"a') OR true --", ""} {
		if _, err := LimitQuery("SELECT 1 FROM iot_table", "x", []string{uid}); err == nil {
			t.Errorf("%q is a uid", uid)
		}
	}
	for _, q := range []string{"SELECT * FROM iot_datasource.Table_x", "SELECT 1 FROM iot_table; -- x", "SELECT 1) AS a; DELETE FROM iot_table; SELECT * FROM (SELECT 1"} {
		if _, err := LimitQuery(q, "x", nil); err == nil {
			t.Errorf("%s", q)
		}
	}
}
