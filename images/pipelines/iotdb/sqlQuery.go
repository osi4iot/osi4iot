package iotdb

import (
	"context"
	"errors"
	"fmt"
	"pipelines/common"
	timeparser "pipelines/timeparser"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"pipelines/utils/sqlcheck"

	pg_query "github.com/pganalyze/pg_query_go/v5"
)

var ErrOnlySelect = fmt.Errorf("only SELECT queries are allowed")
var customVarRegex = regexp.MustCompile(`\$([a-zA-Z][a-zA-Z0-9_]*)`)

var allowedFunNames = []string{"topicFun", "timeFun"}
var customFuncRegex = buildCustomFuncRegex(allowedFunNames)

func buildCustomFuncRegex(names []string) *regexp.Regexp {
    pattern := `\$__(` + strings.Join(names, "|") + `)`
    return regexp.MustCompile(pattern)
}

const IotTablePlaceholder = "iot_table"

type SQLTemplate struct {
	Query     string
	TopicMap  map[string]*common.Topic
	Variables map[string]interface{}
}

const DefaultQueryTimeout = 10 * time.Second

// ReadRows runs the query of a Read node, in a read-only transaction: what its text does is not trusted (a SELECT may
// call a function that writes, or have a WITH that deletes).
func ReadRows(ctx context.Context, dbPool *pgxpool.Pool, sqlTemplate SQLTemplate) ([]map[string]any, error) {
	ctx, cancel := context.WithTimeout(ctx, DefaultQueryTimeout)
	defer cancel()

	query := sqlTemplate.Query
	var args []interface{}

	// Replace custom variables $variable with placeholders
	query, args, err := replaceVariables(sqlTemplate.Query, sqlTemplate.Variables)
	if err != nil {
		return nil, fmt.Errorf("error replacing variables: %w", err)
	}

	// Parse time functions like $__timeFun('now-1h')
	query, err = ParseQueryWithTimeFunc(query)
	if err != nil {
		return nil, fmt.Errorf("error parsing time functions: %w", err)
	}

	// Parse topic functions like $__topicFun('topicRef')
	query, err = ParseQueryWithTopicFunc(query, sqlTemplate.TopicMap)
	if err != nil {
		return nil, fmt.Errorf("error parsing topic functions: %w", err)
	}

	result, err := queryReadOnly(ctx, dbPool, query, args)
	if errors.Is(err, context.DeadlineExceeded) {
		return nil, fmt.Errorf("query timeout exceeded: %w", err)
	}
	return result, err
}

func queryReadOnly(ctx context.Context, dbPool *pgxpool.Pool, query string, args []any) ([]map[string]any, error) {
	tx, err := dbPool.BeginTx(ctx, pgx.TxOptions{AccessMode: pgx.ReadOnly})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(context.WithoutCancel(ctx))
	rows, err := tx.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var result []map[string]any
	for rows.Next() {
		values, err := rows.Values()
		if err != nil {
			return nil, fmt.Errorf("reading a row: %w", err)
		}
		row := make(map[string]any, len(values))
		for i, field := range rows.FieldDescriptions() {
			row[string(field.Name)] = values[i]
		}
		result = append(result, row)
	}
	return result, rows.Err()
}

func ValidateAndResolveQuery(query string, tableName string) (string, error) {
	// 1. Validar contra el placeholder
	if err := ValidateQuery(query, IotTablePlaceholder); err != nil {
		return "", err
	}

	// 2. Reemplazar el placeholder por la tabla real
	resolved := strings.ReplaceAll(query, IotTablePlaceholder, tableName)
	return resolved, nil
}

// LimitQuery leaves in the table of the group only the rows of these topics (a tab limited to the asset of its digital
// twin): it goes around a query already validated, before its placeholder is the table.
func LimitQuery(query, tableName string, topicUids []string) (string, error) {
	if err := ValidateQuery(query, IotTablePlaceholder); err != nil {
		return "", err
	}
	topics := make([]string, 0, len(topicUids))
	for _, uid := range topicUids {
		if !topicUidRegex.MatchString(uid) {
			return "", fmt.Errorf("%q is not the uid of a topic", uid)
		}
		topics = append(topics, "'Topic_"+uid+"'")
	}
	rows := "false"
	if len(topics) > 0 {
		rows = "topic IN (" + strings.Join(topics, ", ") + ")"
	}
	// (the query may end in a comment or in semicolons)
	query = strings.TrimRight(strings.TrimSpace(query), "; \t\r\n")
	limited := fmt.Sprintf("WITH %s AS NOT MATERIALIZED (SELECT * FROM %s WHERE %s) SELECT * FROM (%s\n) AS limited_query", IotTablePlaceholder, tableName, rows, query)
	if _, err := pg_query.Parse(sanitizeCustomFunctionsAndVariables(limited)); err != nil {
		return "", fmt.Errorf("invalid SQL in a limited tab (nothing may go after the last semicolon): %w", err)
	}
	return limited, nil
}

var topicUidRegex = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

func ValidateQuery(query string, allowedTable string) error {
	sanitized := sanitizeCustomFunctionsAndVariables(query)
	result, err := pg_query.Parse(sanitized)
	if err != nil {
		return fmt.Errorf("invalid SQL: %w", err)
	}

	if len(result.Stmts) == 0 {
		return ErrOnlySelect
	}

	// Reject multiple statements (e.g. "SELECT 1; DROP TABLE...")
	if len(result.Stmts) > 1 {
		return fmt.Errorf("only a single statement is allowed")
	}

	stmt := result.Stmts[0].Stmt
	selectStmt := stmt.GetSelectStmt()
	if selectStmt == nil {
		return ErrOnlySelect
	}

	return validateTables(result, allowedTable)
}

// what may be called in a FROM, besides the table of the group: what opens a JSON or a list
var rowFunctions = []string{"unnest", "generate_series", "regexp_split_to_table", "regexp_matches", "string_to_table",
	"json_array_elements", "json_array_elements_text", "json_each", "json_each_text", "json_object_keys", "json_to_record", "json_to_recordset",
	"json_populate_record", "json_populate_recordset", "jsonb_array_elements", "jsonb_array_elements_text", "jsonb_each", "jsonb_each_text",
	"jsonb_object_keys", "jsonb_to_record", "jsonb_to_recordset", "jsonb_populate_record", "jsonb_populate_recordset", "jsonb_path_query"}

func validateTables(result *pg_query.ParseResult, allowedTable string) error {
	return sqlcheck.Problem(result, allowedTable, rowFunctions)
}

func sanitizeCustomFunctionsAndVariables(query string) string {
	query = customFuncRegex.ReplaceAllString(query, "custom_func")
	query = customVarRegex.ReplaceAllString(query, "custom_var")
	return query
}

func ParseQueryWithTimeFunc(query string) (string, error) {
	re := regexp.MustCompile(`\$__timeFun\('(now(?:[/-](?:\d+[smhdwMy]|[dwMy]))*)'\)`)
	matches := re.FindAllStringSubmatch(query, -1)

	if len(matches) == 0 {
		return query, nil
	}

	newQuery := query

	for _, match := range matches {
		timeStr := match[1]
		timeParser := timeparser.NewGrafanaTimeParser(time.UTC)
		parsedTime, err := timeParser.Parse(timeStr)
		if err != nil {
			return "", fmt.Errorf("invalid time format in $__timeFun: %s", timeStr)
		}
		newQuery = strings.ReplaceAll(newQuery, match[0], fmt.Sprintf("'%s'", parsedTime.Format(time.RFC3339)))
	}

	return newQuery, nil
}

func ParseQueryWithTopicFunc(query string, topicMap map[string]*common.Topic) (string, error) {
	re := regexp.MustCompile(`\$__topicFun\('([^']*)'\)`)
	matches := re.FindAllStringSubmatch(query, -1)

	if len(matches) == 0 {
		return query, nil
	}

	newQuery := query

	for _, match := range matches {
		placeholder := match[0]
		topicKey := match[1]

		topic, ok := topicMap[topicKey]
		if !ok {
			return "", fmt.Errorf("no topic found for placeholder: %s", placeholder)
		}

		newQuery = strings.ReplaceAll(newQuery, placeholder, fmt.Sprintf("'Topic_%s'", topic.TopicUid))
	}

	return newQuery, nil
}

func replaceVariables(query string, variables map[string]any) (string, []any, error) {
    var args []any
    argIndex := 1
    replaced := make(map[string]string) // "$varName" -> "$N"
    var replaceErr error

    result := customVarRegex.ReplaceAllStringFunc(query, func(match string) string {
        if replaceErr != nil {
            return match
        }

        // Ignorar funciones custom $__timeFun, $__topicFun
        if strings.HasPrefix(match, "$__") {
            return match
        }

        // Si ya fue reemplazada, reusar el mismo placeholder
        if placeholder, ok := replaced[match]; ok {
            return placeholder
        }

        varName := match[1:] // quitar el "$"
        value, ok := variables[varName]
        if !ok {
            replaceErr = fmt.Errorf("variable '%s' not found in variables map", varName)
            return match
        }

        placeholder := fmt.Sprintf("$%d", argIndex)
        replaced[match] = placeholder
        args = append(args, value)
        argIndex++
        return placeholder
    })

    if replaceErr != nil {
        return "", nil, replaceErr
    }

    return result, args, nil
}
