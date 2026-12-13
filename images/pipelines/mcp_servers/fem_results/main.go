package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"

	_ "github.com/duckdb/duckdb-go/v2"
	"github.com/mark3labs/mcp-go/mcp"
	"github.com/mark3labs/mcp-go/server"
)

type ResultField struct {
	ResultName string `json:"resultName"`
	Units      string `json:"units"`
	// the coefficients of the modes (load cases) of the model as it was computed (pipelines utils/femResults.go)
	DefaultModalValues []float64 `json:"defaultModalValues,omitempty"`
}

// the coefficients of each result when a tool is called without params: those of the model as it was computed
var defaultCoefs = map[string][]float64{}

type ResultsList struct {
	onNodesResults []ResultField
	onGPResults    []ResultField
}

func (r *ResultsList) GetResultNames() []string {
	var names []string

	for _, field := range r.onNodesResults {
		names = append(names, field.ResultName)
	}

	for _, field := range r.onGPResults {
		names = append(names, field.ResultName)
	}

	return names
}

func (rf ResultField) FormatValue(value float64) string {
	var valueStr string
	if value == 0 {
		valueStr = fmt.Sprintf("0.0%s", rf.Units)
	} else {
		valueStr = fmt.Sprintf("%.5g%s", value, rf.Units)
	}
	return valueStr
}

func (r *ResultsList) ExistsResult(name string, location string) bool {
	if location == "nodes" || location == "all" {
		for _, field := range r.onNodesResults {
			if field.ResultName == name {
				return true
			}
		}
	}

	if location == "gauss_points" || location == "all" {
		for _, field := range r.onGPResults {
			if field.ResultName == name {
				return true
			}
		}

	}
	return false
}

// resultsFormat is the version of the files that this server reads (pipelines utils/femResults.go)
const resultsFormat = 2

// Metadata is the part of metadata.json that is used here. The questions are about the first mesh: the others are the
// symbols of the loads and supports, the diagrams…
type Metadata struct {
	Format       int           `json:"format"`
	Path         string        `json:"path"`
	ResultFields []ResultField `json:"resultFields"`
	Meshes       []struct {
		NumNodes    int      `json:"numNodes"`
		NumElems    int      `json:"numElems"`
		NodalFields []string `json:"nodalFields"`
		ElemFields  []string `json:"elemFields"`
	} `json:"meshes"`
	NumberOfSteps int         `json:"numberOfSteps"`
	Ranges        []StepRange `json:"ranges"`
}

// StepRange is the files of a range of steps (load cases, modes or instants), both ends included, from 0
type StepRange struct {
	First int         `json:"first"`
	Last  int         `json:"last"`
	Nodal *ResultFile `json:"nodal"`
	Elem  *ResultFile `json:"elem"`
}

type ResultFile struct {
	Name string `json:"name"`
}

type FemResults struct {
	db            *sql.DB
	setPath       string
	ranges        []StepRange
	numberOfSteps int
	numNodes      int
	numElements   int
	resultsList   *ResultsList
}

// newFemResults reads the metadata of the results in a folder or an s3:// prefix
func newFemResults(db *sql.DB, resultsPath string) (*FemResults, error) {
	jsonData, err := readMetadata(db, joinResultsPath(resultsPath, "metadata.json"))
	if err != nil {
		return nil, fmt.Errorf("error reading metadata JSON: %w", err)
	}
	var metadata Metadata
	if err := json.Unmarshal(jsonData, &metadata); err != nil {
		return nil, fmt.Errorf("error parsing metadata JSON: %w", err)
	}
	if metadata.Format != resultsFormat {
		return nil, fmt.Errorf("the results have the format %d, not %d: pipelines converts them when it starts", metadata.Format, resultsFormat)
	}
	if len(metadata.Meshes) == 0 {
		return nil, fmt.Errorf("the results have no mesh")
	}
	for _, f := range metadata.ResultFields {
		if len(f.DefaultModalValues) > 0 {
			defaultCoefs[f.ResultName] = f.DefaultModalValues
		}
	}
	mesh := metadata.Meshes[0]
	list := &ResultsList{}
	for _, of := range []struct {
		names []string
		list  *[]ResultField
	}{{mesh.NodalFields, &list.onNodesResults}, {mesh.ElemFields, &list.onGPResults}} {
		for _, name := range of.names {
			if field, exists := findResultField(metadata.ResultFields, name); exists {
				*of.list = append(*of.list, *field)
			}
		}
	}
	return &FemResults{
		db:            db,
		setPath:       joinResultsPath(resultsPath, metadata.Path),
		ranges:        metadata.Ranges,
		numberOfSteps: metadata.NumberOfSteps,
		numNodes:      mesh.NumNodes,
		numElements:   mesh.NumElems,
		resultsList:   list,
	}, nil
}

var (
	femResultsInstance *FemResults
	femResultsOnce     sync.Once
)

// GetFemResultsInstance retorna la instancia única de los resultados FEM
func GetFemResultsInstance() *FemResults {
	femResultsOnce.Do(func() {
		var resultsPath string
		flag.StringVar(&resultsPath, "results_path", "./data",
			"FEM results: s3://bucket/prefix (bucket settings from the MCP_S3_* environment) or a local directory")
		flag.StringVar(&modelLabel, "model", "",
			"What the results are of, said in the description of each tool (a slide can have several FEM models, each with its own server)")
		flag.Parse()

		db, err := sql.Open("duckdb", "")
		if err != nil {
			log.Fatal("Error connecting to DuckDB:", err)
		}
		// One connection: the S3 settings below are per connection, and
		// the server answers one tool call at a time anyway.
		db.SetMaxOpenConns(1)

		// Verificar que la conexión esté disponible
		if err := db.Ping(); err != nil {
			log.Fatal("Error verifying connection to DuckDB:", err)
		}

		if isS3Path(resultsPath) {
			if err := setupS3(db); err != nil {
				log.Fatal("Error configuring S3 access:", err)
			}
		}

		femResultsInstance, err = newFemResults(db, resultsPath)
		if err != nil {
			log.Fatal(err)
		}
	})
	return femResultsInstance
}

// GetDB retorna la conexión de base de datos
func (f *FemResults) GetDB() *sql.DB {
	return f.db
}

// Close cierra la conexión de la base de datos
func (f *FemResults) Close() error {
	if f.db != nil {
		return f.db.Close()
	}
	return nil
}

func (f *FemResults) GetNumElements() int {
	return f.numElements
}

func (f *FemResults) GetNumNodes() int {
	return f.numNodes
}

func (f *FemResults) findResultField(location string, targetName string) (*ResultField, bool) {
	var fields []ResultField
	switch location {
	case "nodes":
		fields = f.resultsList.onNodesResults
	case "gauss_points":
		fields = f.resultsList.onGPResults
	}
	for i, field := range fields {
		if field.ResultName == targetName {
			return &fields[i], true
		}
	}
	return nil, false
}

func (f *FemResults) FormatValue(resultName string, value float64) (string, error) {
	var resultField *ResultField
	resultField, exists1 := f.findResultField("nodes", resultName)
	if exists1 {
		return resultField.FormatValue(value), nil
	}

	resultField, exists2 := f.findResultField("gauss_points", resultName)
	if exists2 {
		return resultField.FormatValue(value), nil
	}

	return "", fmt.Errorf("result field not found")
}

// modelLabel says what the results are of ("the FEM model portico of the slide"): the agent starts a server for each
// FEM model of a slide, and tells them apart by it
var modelLabel string

// forModel puts modelLabel before the description of a tool
func forModel(t mcp.Tool) mcp.Tool {
	if modelLabel != "" {
		t.Description = "Results of " + modelLabel + ". " + t.Description
	}
	return t
}

const paramsDescription = "Optional: the factor of each load case (or mode), in order; the value is sum(factor_i * result_i). " +
	"Leave it out for the results as the model was computed."

func main() {
	// Obtener la instancia única de los resultados FEM
	femResultsSingleton := GetFemResultsInstance()
	defer femResultsSingleton.Close()

	// Create MCP server with basic capabilities
	mcpServer := server.NewMCPServer(
		"fem-results",
		"1.0.0",
		server.WithToolCapabilities(true),
		server.WithInstructions("Get information about Finite Element Method results."),
	)

	// Create and add the results list tool
	resultsListTool := mcp.NewTool(
		"results-list",
		mcp.WithDescription(
			"Get the list of available results",
		),
	)
	mcpServer.AddTool(forModel(resultsListTool), handleResultsList)

	// Create and add the num-elements tool
	numElementsTool := mcp.NewTool(
		"num-elements",
		mcp.WithDescription(
			"Get the number of elements in the mesh",
		),
	)
	mcpServer.AddTool(forModel(numElementsTool), handleNumElements)

	// Create and add the num-nodes tool
	numNodesTool := mcp.NewTool(
		"num-nodes",
		mcp.WithDescription(
			"Get the number of nodes of the mesh",
		),
	)
	mcpServer.AddTool(forModel(numNodesTool), handleNumNodes)

	// Create and add the max-value tool
	maxValueTool := mcp.NewTool(
		"max-value",
		mcp.WithDescription(
			"Get the maximum value of the indicated result",
		),
		mcp.WithString("result_name",
			mcp.Description("Name of the result"),
			mcp.Required(),
		),
		mcp.WithArray(
			"params",
			mcp.WithNumberItems(),
			mcp.Description(paramsDescription),
		),
	)
	mcpServer.AddTool(forModel(maxValueTool), handleMaxValue)

	// Create and add the min-value tool
	minValueTool := mcp.NewTool(
		"min-value",
		mcp.WithDescription(
			"Get the minimum value of the indicated result",
		),
		mcp.WithString("result_name",
			mcp.Description("Name of the result"),
			mcp.Required(),
		),
		mcp.WithArray(
			"params",
			mcp.WithNumberItems(),
			mcp.Description(paramsDescription),
		),
	)
	mcpServer.AddTool(forModel(minValueTool), handleMinValue)

	// Create and add the critical-value tool
	criticalValueTool := mcp.NewTool(
		"critical-value",
		mcp.WithDescription(
			"Get the critical value of the indicated result",
		),
		mcp.WithArray(
			"result_names",
			mcp.WithStringItems(),
			mcp.Min(1),
			mcp.Required(),
		),
		mcp.WithArray(
			"params",
			mcp.WithNumberItems(),
			mcp.Description(paramsDescription),
		),
	)
	mcpServer.AddTool(forModel(criticalValueTool), handleCriticalValue)

	// Create and add the nodal-value tool
	nodalValueTool := mcp.NewTool(
		"nodal-value",
		mcp.WithDescription(
			"Get the value of the indicated result at the node level",
		),
		mcp.WithString("result_name",
			mcp.Description("Name of the result"),
			mcp.Required(),
		),
		mcp.WithNumber("node_id",
			mcp.Description("ID of the node"),
			mcp.Required(),
		),
		mcp.WithArray(
			"params",
			mcp.WithNumberItems(),
			mcp.Description(paramsDescription),
		),
	)
	mcpServer.AddTool(forModel(nodalValueTool), handleNodalValue)

	// Create and add the elem-value tool
	elemValueTool := mcp.NewTool(
		"elem-value",
		mcp.WithDescription(
			"Get the value of the indicated result at the element level",
		),
		mcp.WithString("result_name",
			mcp.Description("Name of the result"),
			mcp.Required(),
		),
		mcp.WithNumber("element_id",
			mcp.Description("ID of the element"),
			mcp.Required(),
		),
		mcp.WithArray(
			"params",
			mcp.WithNumberItems(),
			mcp.Description(paramsDescription),
		),
	)
	mcpServer.AddTool(forModel(elemValueTool), handleElemValue)

	// Run server
	if err := server.ServeStdio(mcpServer); err != nil {
		log.Fatalf("Server error: %v", err)
	}
}

// handleResultsList handles the results-list tool calls
func handleResultsList(
	ctx context.Context,
	request mcp.CallToolRequest,
) (*mcp.CallToolResult, error) {
	femResults := GetFemResultsInstance()
	resultsList := femResults.resultsList.GetResultNames()
	return mcp.NewToolResultText(strings.Join(resultsList, "\n")), nil
}

func handleNumElements(
	ctx context.Context,
	request mcp.CallToolRequest,
) (*mcp.CallToolResult, error) {
	femResults := GetFemResultsInstance()
	numElements := femResults.numElements
	return mcp.NewToolResultText(fmt.Sprintf("%d", numElements)), nil
}

func handleNumNodes(
	ctx context.Context,
	request mcp.CallToolRequest,
) (*mcp.CallToolResult, error) {
	femResults := GetFemResultsInstance()
	numNodes := femResults.numNodes
	return mcp.NewToolResultText(fmt.Sprintf("%d", numNodes)), nil
}

func handleMaxValue(
	ctx context.Context,
	request mcp.CallToolRequest,
) (*mcp.CallToolResult, error) {
	arguments := request.GetArguments()
	resultName, ok := arguments["result_name"].(string)
	if !ok {
		return nil, fmt.Errorf("invalid or missing 'result_name' argument")
	}

	params, err := getParams(arguments)
	if err != nil {
		return nil, fmt.Errorf("error fetching params: %v", err)
	}

	femResults := GetFemResultsInstance()
	db := femResults.GetDB()
	resultsList := femResults.resultsList

	if !resultsList.ExistsResult(resultName, "all") {
		return nil, fmt.Errorf("result '%s' not found", resultName)
	}

	var maxValue float64
	var maxNode int32
	var maxElem int32
	var maxGP int32

	if resultsList.ExistsResult(resultName, "nodes") {
		source, err := femResults.source("nodes", params, resultName)
		if err != nil {
			return nil, fmt.Errorf("error fetching expression for nodes: %v", err)
		}
		query := fmt.Sprintf(`
			SELECT 
				v0 AS max_val,
				node AS max_node
			FROM %s
			ORDER BY v0 DESC NULLS LAST, node
			LIMIT 1;
        `, source)

		err = db.QueryRow(query).Scan(&maxValue, &maxNode)
		if err != nil {
			return nil, fmt.Errorf("error executing query for nodes: %v", err)
		}

		maxValueWithUnits, err := femResults.FormatValue(resultName, maxValue)
		if err != nil {
			return nil, fmt.Errorf("error formatting max value: %v", err)
		}
		return mcp.NewToolResultText(fmt.Sprintf("Max value %s in Node %d", maxValueWithUnits, maxNode)), nil
	}

	if resultsList.ExistsResult(resultName, "gauss_points") {
		source, err := femResults.source("gauss_points", params, resultName)
		if err != nil {
			return nil, fmt.Errorf("error fetching expression for gauss points: %v", err)
		}

		query := fmt.Sprintf(`
			SELECT 
				v0 AS max_val,
				elem AS max_elem,
				point AS max_gp
			FROM %s
			ORDER BY v0 DESC NULLS LAST, elem, point
			LIMIT 1;
        `, source)

		err = db.QueryRow(query).Scan(&maxValue, &maxElem, &maxGP)
		if err != nil {
			return nil, fmt.Errorf("error executing query for gauss points: %v", err)
		}

		maxValueWithUnits, err := femResults.FormatValue(resultName, maxValue)
		if err != nil {
			return nil, fmt.Errorf("error formatting max value: %v", err)
		}
		message := fmt.Sprintf("Max value %s at element %d, gauss point %d", maxValueWithUnits, maxElem, maxGP)
		return mcp.NewToolResultText(message), nil
	}

	return nil, fmt.Errorf("result '%s' not found", resultName)
}

func handleMinValue(
	ctx context.Context,
	request mcp.CallToolRequest,
) (*mcp.CallToolResult, error) {
	arguments := request.GetArguments()
	resultName, ok := arguments["result_name"].(string)
	if !ok {
		return nil, fmt.Errorf("invalid or missing 'result_name' argument")
	}

	params, err := getParams(arguments)
	if err != nil {
		return nil, fmt.Errorf("error fetching params: %v", err)
	}

	femResults := GetFemResultsInstance()
	db := femResults.GetDB()
	resultsList := femResults.resultsList

	if !resultsList.ExistsResult(resultName, "all") {
		return nil, fmt.Errorf("result '%s' not found", resultName)
	}

	var minValue float64
	var minNode int32
	var minElem int32
	var minGP int32

	if resultsList.ExistsResult(resultName, "nodes") {
		source, err := femResults.source("nodes", params, resultName)
		if err != nil {
			return nil, fmt.Errorf("error fetching expression for nodes: %v", err)
		}

		query := fmt.Sprintf(`
			SELECT 
				v0 AS min_val,
				node AS min_node
			FROM %s
			ORDER BY v0 ASC NULLS LAST, node
			LIMIT 1;
        `, source)

		err = db.QueryRow(query).Scan(&minValue, &minNode)
		if err != nil {
			return nil, fmt.Errorf("error executing query for nodes: %v", err)
		}

		minValueWithUnits, err := femResults.FormatValue(resultName, minValue)
		if err != nil {
			return nil, fmt.Errorf("error formatting min value: %v", err)
		}
		return mcp.NewToolResultText(fmt.Sprintf("Min value %s in Node %d", minValueWithUnits, minNode)), nil
	}

	if resultsList.ExistsResult(resultName, "gauss_points") {
		source, err := femResults.source("gauss_points", params, resultName)
		if err != nil {
			return nil, fmt.Errorf("error fetching expression for gauss points: %v", err)
		}

		// Opción 1: Query simple que encuentra el mínimo y luego obtiene elem/GP
		query := fmt.Sprintf(`
			SELECT 
				v0 AS min_val,
				elem AS min_elem,
				point AS min_gp
			FROM %s
			ORDER BY v0 ASC NULLS LAST, elem, point
			LIMIT 1;
        `, source)

		err = db.QueryRow(query).Scan(&minValue, &minElem, &minGP)
		if err != nil {
			return nil, fmt.Errorf("error executing query for gauss points: %v", err)
		}

		minValueWithUnits, err := femResults.FormatValue(resultName, minValue)
		if err != nil {
			return nil, fmt.Errorf("error formatting min value: %v", err)
		}
		message := fmt.Sprintf("Min value %s at element %d, gauss point %d", minValueWithUnits, minElem, minGP)
		return mcp.NewToolResultText(message), nil
	}

	return nil, fmt.Errorf("result '%s' not found", resultName)
}

func handleCriticalValue(
	ctx context.Context,
	request mcp.CallToolRequest,
) (*mcp.CallToolResult, error) {
	arguments := request.GetArguments()

	resultNames, err := getResultNames(arguments)
	if err != nil {
		return nil, fmt.Errorf("error fetching result names: %v", err)
	}

	params, err := getParams(arguments)
	if err != nil {
		return nil, fmt.Errorf("error fetching params: %v", err)
	}

	femResults := GetFemResultsInstance()
	db := femResults.GetDB()
	resultsList := femResults.resultsList

	location := ""
	for ires, resultName := range resultNames {
		resultLocation := ""
		if resultsList.ExistsResult(resultName, "nodes") {
			resultLocation = "nodes"
		}
		if resultsList.ExistsResult(resultName, "gauss_points") {
			resultLocation = "gauss_points"
		}
		if ires == 0 && resultLocation != "" {
			location = resultLocation
		} else if resultLocation != location {
			return nil, fmt.Errorf("invalid result names: %v", err)
		}
	}
	if location == "" {
		return nil, fmt.Errorf("invalid result names: %v", err)
	}

	var criticalValue float64
	var criticalNode int32
	var criticalElem int32
	var criticalGP int32

	if location == "nodes" {
		source, err := femResults.source("nodes", params, resultNames...)
		if err != nil {
			return nil, fmt.Errorf("error fetching expression for nodes: %v", err)
		}
		query := fmt.Sprintf(`
			SELECT 
				%s AS max_val,
				node AS max_node
			FROM %s
			ORDER BY %s DESC NULLS LAST, node
			LIMIT 1;
        `, criticalExpression(len(resultNames)), source, criticalExpression(len(resultNames)))

		err = db.QueryRow(query).Scan(&criticalValue, &criticalNode)
		if err != nil {
			return nil, fmt.Errorf("error executing query for nodes: %v", err)
		}

		criticalValueWithUnits, err := femResults.FormatValue(resultNames[0], criticalValue)
		if err != nil {
			return nil, fmt.Errorf("error formatting critical value: %v", err)
		}
		return mcp.NewToolResultText(fmt.Sprintf("Critical value %s in Node %d", criticalValueWithUnits, criticalNode)), nil
	}

	if location == "gauss_points" {
		source, err := femResults.source("gauss_points", params, resultNames...)
		if err != nil {
			return nil, fmt.Errorf("error fetching expression for gauss points: %v", err)
		}

		query := fmt.Sprintf(`
			SELECT 
				%s AS max_val,
				elem AS max_elem,
				point AS max_gp
			FROM %s
			ORDER BY %s DESC NULLS LAST, elem, point
			LIMIT 1;
        `, criticalExpression(len(resultNames)), source, criticalExpression(len(resultNames)))

		err = db.QueryRow(query).Scan(&criticalValue, &criticalElem, &criticalGP)
		if err != nil {
			return nil, fmt.Errorf("error executing query for gauss points: %v", err)
		}

		criticalValueWithUnits, err := femResults.FormatValue(resultNames[0], criticalValue)
		if err != nil {
			return nil, fmt.Errorf("error formatting critical value: %v", err)
		}
		message := fmt.Sprintf("Critical value %s at element %d, gauss point %d", criticalValueWithUnits, criticalElem, criticalGP)
		return mcp.NewToolResultText(message), nil
	}

	return nil, fmt.Errorf("invalid result names: %v", err)
}

func handleNodalValue(ctx context.Context,
	request mcp.CallToolRequest,
) (*mcp.CallToolResult, error) {
	femResults := GetFemResultsInstance()
	arguments := request.GetArguments()
	resultName, ok := arguments["result_name"].(string)
	if !ok {
		return nil, fmt.Errorf("invalid or missing 'result_name' parameter")
	}

	nodeIDFloat, ok := arguments["node_id"].(float64)
	if !ok {
		return nil, fmt.Errorf("invalid or missing 'node_id' parameter")
	}
	nodeID := int(nodeIDFloat)
	if nodeID < 0 || nodeID > femResults.GetNumNodes() {
		return nil, fmt.Errorf("invalid 'node_id' parameter")
	}

	params, err := getParams(arguments)
	if err != nil {
		return nil, fmt.Errorf("error fetching params: %v", err)
	}

	db := femResults.GetDB()
	resultsList := femResults.resultsList
	if !resultsList.ExistsResult(resultName, "nodes") {
		return nil, fmt.Errorf("result '%s' not found in nodes", resultName)
	}

	source, err := femResults.source("nodes", params, resultName)
	if err != nil {
		return nil, fmt.Errorf("error fetching expression for nodes: %v", err)
	}

	var nodalValue float64

	query := fmt.Sprintf(`
        SELECT v0 as node_value
        FROM %s
        WHERE node = ?;
    `, source)

	err = db.QueryRow(query, nodeID).Scan(&nodalValue)
	if err != nil {
		return nil, fmt.Errorf("error executing query for nodes: %v", err)
	}

	nodalValueWithUnits, err := femResults.FormatValue(resultName, nodalValue)
	if err != nil {
		return nil, fmt.Errorf("error formatting nodal value: %v", err)
	}

	return mcp.NewToolResultText(fmt.Sprintf("Node value for '%s': %s", resultName, nodalValueWithUnits)), nil
}

func handleElemValue(ctx context.Context,
	request mcp.CallToolRequest,
) (*mcp.CallToolResult, error) {
	femResults := GetFemResultsInstance()
	arguments := request.GetArguments()
	resultName, ok := arguments["result_name"].(string)
	if !ok {
		return nil, fmt.Errorf("invalid or missing 'result_name' parameter")
	}

	elementIDFloat, ok := arguments["element_id"].(float64)
	if !ok {
		return nil, fmt.Errorf("invalid or missing 'element_id' parameter")
	}
	elementID := int(elementIDFloat)
	if elementID < 0 || elementID > femResults.GetNumElements() {
		return nil, fmt.Errorf("invalid 'element_id' parameter")
	}

	params, err := getParams(arguments)
	if err != nil {
		return nil, fmt.Errorf("error fetching params: %v", err)
	}

	db := femResults.GetDB()
	resultsList := femResults.resultsList
	if !resultsList.ExistsResult(resultName, "gauss_points") {
		return nil, fmt.Errorf("result '%s' not found in elements", resultName)
	}

	source, err := femResults.source("gauss_points", params, resultName)
	if err != nil {
		return nil, fmt.Errorf("error fetching expression for elements: %v", err)
	}

	var avgValue float64
	var minValue float64
	var maxValue float64

	query := fmt.Sprintf(`
        SELECT 
            AVG(v0) as avg_result,
            MIN(v0) as min_result,
            MAX(v0) as max_result,
        FROM %s
        WHERE elem = ?
        GROUP BY elem;
    `, source)

	err = db.QueryRow(query, elementID).Scan(&avgValue, &minValue, &maxValue)
	if err != nil {
		return nil, fmt.Errorf("error executing query for elements: %v", err)
	}

	avgValueWithUnits, err := femResults.FormatValue(resultName, avgValue)
	if err != nil {
		return nil, fmt.Errorf("error formatting element value: %v", err)
	}

	minValueWithUnits, err := femResults.FormatValue(resultName, minValue)
	if err != nil {
		return nil, fmt.Errorf("error formatting element value: %v", err)
	}

	maxValueWithUnits, err := femResults.FormatValue(resultName, maxValue)
	if err != nil {
		return nil, fmt.Errorf("error formatting element value: %v", err)
	}

	return mcp.NewToolResultText(fmt.Sprintf("Element values for '%s': avg= %v, min= %v, max= %v", resultName,
		avgValueWithUnits,
		minValueWithUnits,
		maxValueWithUnits,
	)), nil
}

// source gives the values of some results in the first mesh as a table for a query: node (or elem and point) and v0, v1…,
// one for each result: the sum of its steps (load cases, modes or instants) by their factors. Only the steps whose factor
// is not 0 are read.
func (f *FemResults) source(location string, params []float64, resultNames ...string) (string, error) {
	ids := "node"
	if location == "gauss_points" {
		ids = "elem, point"
	}
	steps := map[int]bool{}
	var sums []string
	for i, name := range resultNames {
		var cases strings.Builder
		for step, factor := range coefsOf(name, params, f.numberOfSteps) {
			if step >= f.numberOfSteps || factor == 0 {
				continue
			}
			steps[step] = true
			fmt.Fprintf(&cases, " WHEN %d THEN %s", step, strconv.FormatFloat(factor, 'g', -1, 64))
		}
		if cases.Len() == 0 {
			sums = append(sums, fmt.Sprintf("0.0::DOUBLE AS v%d", i))
			continue
		}
		sums = append(sums, fmt.Sprintf("SUM(%s::DOUBLE * CASE step%s ELSE 0 END) AS v%d", quoteIdentifier(name), cases.String(), i))
	}
	if len(steps) == 0 {
		steps[0] = true // every value is 0, but the rows are needed
	}
	var files, wanted []string
	for _, r := range f.ranges {
		file := r.Nodal
		if location == "gauss_points" {
			file = r.Elem
		}
		needed := false
		for step := r.First; step <= r.Last; step++ {
			if steps[step] {
				needed = true
				wanted = append(wanted, strconv.Itoa(step))
			}
		}
		if needed && file != nil {
			files = append(files, quoteString(joinResultsPath(f.setPath, file.Name)))
		}
	}
	if len(files) == 0 {
		return "", fmt.Errorf("there are no values of '%s'", strings.Join(resultNames, "', '"))
	}
	return fmt.Sprintf("(SELECT %s, %s FROM read_parquet([%s]) WHERE mesh = 0 AND step IN (%s) GROUP BY %s)",
		ids, strings.Join(sums, ", "), strings.Join(files, ", "), strings.Join(wanted, ", "), ids), nil
}

// criticalExpression is the largest of the absolute values of the results of a source
func criticalExpression(results int) string {
	var values []string
	for i := 0; i < results; i++ {
		values = append(values, fmt.Sprintf("ABS(v%d)", i))
	}
	return "GREATEST(" + strings.Join(values, ", ") + ")"
}

func quoteString(s string) string { return "'" + strings.ReplaceAll(s, "'", "''") + "'" }

func quoteIdentifier(s string) string { return `"` + strings.ReplaceAll(s, `"`, `""`) + `"` }

// coefsOf gives the factors of a result: those given, else those the model was computed with (one per mode)
func coefsOf(resultName string, params []float64, modes int) []float64 {
	if len(params) > 0 {
		return params
	}
	if d := defaultCoefs[resultName]; len(d) > 0 {
		return d
	}
	ones := make([]float64, modes)
	for i := range ones {
		ones[i] = 1
	}
	if modes > 1 {
		// without the model's factors, the first load case
		for i := 1; i < modes; i++ {
			ones[i] = 0
		}
	}
	return ones
}

func isS3Path(p string) bool {
	return strings.HasPrefix(p, "s3://")
}

// joinResultsPath joins a file name to a local directory or an s3:// URI.
func joinResultsPath(base, name string) string {
	if isS3Path(base) {
		return strings.TrimRight(base, "/") + "/" + name
	}
	return filepath.Join(base, name)
}

// readMetadata reads metadata.json from S3 (through DuckDB's httpfs) or
// from disk.
func readMetadata(db *sql.DB, path string) ([]byte, error) {
	if !isS3Path(path) {
		return os.ReadFile(path)
	}
	var content string
	if err := db.QueryRow("SELECT content FROM read_text(?)", path).Scan(&content); err != nil {
		return nil, err
	}
	return []byte(content), nil
}

// setupS3 loads httpfs and points DuckDB at the platform's bucket, from
// the environment pipelines passes on: MCP_S3_REGION,
// MCP_S3_ACCESS_KEY_ID, MCP_S3_SECRET_ACCESS_KEY and MCP_S3_ENDPOINT
// (empty for AWS S3; http://garage:3900 for Garage).
//
// In the pipelines image the httpfs extension is already on disk
// (DUCKDB_EXT_DIR) and there is no network access to download it.
func setupS3(db *sql.DB) error {
	exec := func(stmt string, args ...any) error {
		if _, err := db.Exec(stmt, args...); err != nil {
			return fmt.Errorf("%s: %w", strings.SplitN(stmt, "=", 2)[0], err)
		}
		return nil
	}

	if home := os.Getenv("DUCKDB_HOME_DIR"); home != "" {
		if err := exec("SET home_directory=" + quoteString(home)); err != nil {
			return err
		}
	} else if _, err := os.Stat("/tmp/duckdb"); err == nil {
		if err := exec("SET home_directory='/tmp/duckdb'"); err != nil {
			return err
		}
	}

	installed := false
	if extDir := os.Getenv("DUCKDB_EXT_DIR"); extDir != "" {
		if err := exec("SET extension_directory=" + quoteString(extDir)); err != nil {
			return err
		}
		file := filepath.Join(extDir, "httpfs.duckdb_extension")
		if _, err := os.Stat(file); err == nil {
			if err := exec("INSTALL " + quoteString(file)); err != nil {
				return err
			}
			installed = true
		}
	}
	if !installed {
		if err := exec("INSTALL httpfs"); err != nil {
			return err
		}
	}
	if err := exec("LOAD httpfs"); err != nil {
		return err
	}

	region := os.Getenv("MCP_S3_REGION")
	if region == "" {
		region = "us-east-1"
	}
	stmts := []string{"SET s3_region=" + quoteString(region)}
	if v := os.Getenv("MCP_S3_ACCESS_KEY_ID"); v != "" {
		stmts = append(stmts, "SET s3_access_key_id="+quoteString(v))
	}
	if v := os.Getenv("MCP_S3_SECRET_ACCESS_KEY"); v != "" {
		stmts = append(stmts, "SET s3_secret_access_key="+quoteString(v))
	}
	if raw := strings.TrimSpace(os.Getenv("MCP_S3_ENDPOINT")); raw != "" {
		useSSL := !strings.HasPrefix(raw, "http://")
		endpoint := strings.TrimRight(strings.TrimPrefix(strings.TrimPrefix(raw, "https://"), "http://"), "/")
		stmts = append(stmts,
			"SET s3_endpoint="+quoteString(endpoint),
			"SET s3_url_style='path'",
			fmt.Sprintf("SET s3_use_ssl=%v", useSSL),
		)
	}
	for _, stmt := range stmts {
		if err := exec(stmt); err != nil {
			return err
		}
	}
	return nil
}

func getParams(arguments map[string]any) ([]float64, error) {
	if arguments["params"] == nil {
		return nil, nil // the model's own factors
	}
	rawParams, ok := arguments["params"].([]interface{})
	if !ok {
		return nil, fmt.Errorf("invalid 'params' argument: a list of numbers")
	}
	var params []float64
	for _, param := range rawParams {
		if f, ok := param.(float64); ok {
			params = append(params, f)
		} else {
			return nil, fmt.Errorf("invalid param type: expected number")
		}
	}
	return params, nil
}

func getResultNames(arguments map[string]any) ([]string, error) {
	rawResultNames, ok := arguments["result_names"].([]interface{})
	if !ok {
		return nil, fmt.Errorf("invalid or missing 'result_names' argument")
	}
	var resultNames []string
	for _, param := range rawResultNames {
		if f, ok := param.(string); ok {
			resultNames = append(resultNames, f)
		} else {
			return nil, fmt.Errorf("invalid param type: expected string")
		}
	}
	return resultNames, nil
}

func findResultField(fields []ResultField, targetName string) (*ResultField, bool) {
	for i, field := range fields {
		if field.ResultName == targetName {
			return &fields[i], true
		}
	}
	return nil, false
}
