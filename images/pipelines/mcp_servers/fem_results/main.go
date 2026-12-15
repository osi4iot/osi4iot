package main

import (
	"database/sql"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	_ "github.com/duckdb/duckdb-go/v2"
	"github.com/mark3labs/mcp-go/mcp"
	"github.com/mark3labs/mcp-go/server"
	femresults "github.com/osi4iot/fem_go_lib/results"
)

// resultsFormat is the version of the files that this server reads (processor.go of the package results of fem_go_lib,
// where each file is described). How the values are combined is in its content.go.
const resultsFormat = 3

type ResultField struct {
	ResultName string `json:"resultName"`
	Units      string `json:"units"`
	// false: its values do not add up (a von Mises given in the states)
	Linear *bool `json:"linear"`
	// the states that have a column of it (nil: all of them); it is 0 in the others
	States  []int                  `json:"states"`
	Derived *femresults.FemDerived `json:"derived"`
	// only a component of a derived one: the viewer does not offer it, nor is it listed here
	Hidden bool `json:"hidden"`
}

func (r ResultField) femResult() femresults.FemResult {
	return femresults.FemResult{Name: r.ResultName, Derived: r.Derived, Nonlinear: r.Linear != nil && !*r.Linear}
}

func (r ResultField) FormatValue(value float64) string {
	if value == 0 {
		return "0.0" + r.Units
	}
	return fmt.Sprintf("%.5g%s", value, r.Units)
}

// fileRange is the files of a range of states or steps, both ends included
type fileRange struct {
	First int        `json:"first"`
	Last  int        `json:"last"`
	Nodal *namedFile `json:"nodal"`
	Elem  *namedFile `json:"elem"`
}

type namedFile struct {
	Name string `json:"name"`
}

// Manifest is the part of manifest.json that is used here. The questions are about the meshes of the model: the others are
// the symbols of the loads and supports, and the diagrams. The nodes and the elements are numbered in each mesh.
type Manifest struct {
	femresults.FemContent
	Format       int           `json:"format"`
	Path         string        `json:"path"`
	ResultFields []ResultField `json:"resultFields"`
	Meshes       []Mesh        `json:"meshes"`
	Files        struct {
		States    []fileRange `json:"states"`
		Steps     []fileRange `json:"steps"`
		StepIndex *namedFile  `json:"stepIndex"`
		Histories []namedFile `json:"histories"`
	} `json:"files"`
	Warnings []string `json:"warnings"`
}

type Mesh struct {
	Name        string          `json:"name"`
	Symbols     string          `json:"symbols"`
	Diagram     json.RawMessage `json:"diagram"`
	NumNodes    int             `json:"numNodes"`
	NumElems    int             `json:"numElems"`
	NodalFields []string        `json:"nodalFields"`
	ElemFields  []string        `json:"elemFields"`
}

// the places of the results
const (
	onNodes    = "nodes"
	onElements = "elements" // three points in each element (triangle)
)

type FemResults struct {
	db       *sql.DB
	setPath  string
	manifest Manifest
	meshes   []int         // those of the model
	nodes    []ResultField // of any of them
	elements []ResultField

	// what was read last, by its file, column and step
	cache      map[string][]float32
	cacheBytes int
	histories  map[string][]map[int]float64
	axes       map[string][]float64
	points     map[string][][]float64 // of the sequences that depend on parameters
}

// the values kept in memory: each FEM model of a conversation has a server of its own
const cacheLimit = 128 << 20

// newFemResults reads the manifest of the results in a folder or an s3:// prefix
func newFemResults(db *sql.DB, resultsPath string) (*FemResults, error) {
	data, err := readManifest(db, joinResultsPath(resultsPath, "manifest.json"))
	if err != nil {
		return nil, fmt.Errorf("error reading the manifest: %w", err)
	}
	f := &FemResults{db: db, cache: map[string][]float32{}, histories: map[string][]map[int]float64{}, axes: map[string][]float64{}, points: map[string][][]float64{}}
	if err := json.Unmarshal(data, &f.manifest); err != nil {
		return nil, fmt.Errorf("error parsing the manifest: %w", err)
	}
	m := &f.manifest
	if m.Format != resultsFormat {
		return nil, fmt.Errorf("the results have the format %d, not %d: pipelines converts them when it starts", m.Format, resultsFormat)
	}
	if len(m.Meshes) == 0 {
		return nil, fmt.Errorf("the results have no mesh")
	}
	if err := m.Check(); err != nil {
		return nil, err
	}
	f.setPath = joinResultsPath(resultsPath, m.Path)
	for i, mesh := range m.Meshes {
		if mesh.Symbols == "" && len(mesh.Diagram) == 0 {
			f.meshes = append(f.meshes, i)
		}
	}
	if len(f.meshes) == 0 {
		f.meshes = []int{0}
	}
	add := func(list *[]ResultField, field ResultField) {
		if !slices.ContainsFunc(*list, func(r ResultField) bool { return r.ResultName == field.ResultName }) {
			*list = append(*list, field)
		}
	}
	for _, of := range []struct {
		place string
		list  *[]ResultField
	}{{onNodes, &f.nodes}, {onElements, &f.elements}} {
		for _, mesh := range f.meshes {
			for _, name := range f.fieldsOf(mesh, of.place) {
				for _, field := range m.ResultFields {
					if field.ResultName == name && field.Derived == nil && !field.Hidden {
						add(of.list, field)
					}
				}
			}
		}
		for _, field := range m.ResultFields {
			if field.Derived != nil && len(f.meshesWith(of.place, field)) > 0 {
				add(of.list, field)
			}
		}
	}
	return f, nil
}

func (f *FemResults) fieldsOf(mesh int, place string) []string {
	if place == onNodes {
		return f.manifest.Meshes[mesh].NodalFields
	}
	return f.manifest.Meshes[mesh].ElemFields
}

// meshesWith are the meshes of the model that have all of some results
func (f *FemResults) meshesWith(place string, results ...ResultField) []int {
	var out []int
	for _, mesh := range f.meshes {
		fields, all := f.fieldsOf(mesh, place), true
		for _, r := range results {
			if r.Derived == nil {
				all = all && slices.Contains(fields, r.ResultName)
				continue
			}
			all = all && len(r.Derived.Of) > 0
			for _, component := range r.Derived.Of {
				all = all && slices.Contains(fields, component)
			}
		}
		if all {
			out = append(out, mesh)
		}
	}
	return out
}

// ofMesh says in which mesh something is, when the model has several
func (f *FemResults) ofMesh(mesh int) string {
	if len(f.meshes) < 2 {
		return ""
	}
	return fmt.Sprintf(" of the mesh %q", f.manifest.Meshes[mesh].Name)
}

func (f *FemResults) Close() error { return f.db.Close() }

// find looks for a result and the place where it is
func (f *FemResults) find(name string) (ResultField, string, error) {
	for _, of := range []struct {
		place  string
		fields []ResultField
	}{{onNodes, f.nodes}, {onElements, f.elements}} {
		for _, field := range of.fields {
			if field.ResultName == name {
				return field, of.place, nil
			}
		}
	}
	return ResultField{}, "", fmt.Errorf("result '%s' not found", name)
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

// withSelection adds to a tool the arguments that say which values are asked for: a combination, an instant of it…
func withSelection(t *mcp.Tool) {
	for _, option := range []mcp.ToolOption{
		mcp.WithString("combination",
			mcp.Description("Optional: the name of a combination, or of a state, history, sequence or spectrum alone (describe-results lists them). Leave it out for the one shown by default.")),
		mcp.WithObject("coefficients",
			mcp.Description("Optional, instead of combination: the factor of each state, history, sequence or spectrum by its name, as {\"G\": 1.35, \"Q\": 1.5}. Those left out are 0."),
			mcp.AdditionalProperties(map[string]any{"type": "number"})),
		mcp.WithNumber("at",
			mcp.Description("Optional, for results that change along an axis: the time (or load factor, frequency…) at which they are wanted, in the units that describe-results gives. Leave it out for the instant shown by default.")),
		mcp.WithNumber("step",
			mcp.Description("Optional, instead of at: the number of the step, from 1.")),
		mcp.WithString("case",
			mcp.Description("Optional, instead of at: the name of the case, when the steps are cases of a nonlinear analysis.")),
		mcp.WithObject("parameters",
			mcp.Description("Optional, for results that depend on parameters (describe-results lists them: pressures, the position of a load…): the value of each one, as {\"p_int\": 310}. Those left out have their default. Between the values calculated the results are interpolated, and the answer says it."),
			mcp.AdditionalProperties(map[string]any{"type": "number"})),
		mcp.WithString("over", mcp.Enum("time", "combinations", "parameters"),
			mcp.Description("Optional: look in all the instants or steps of the combination (\"time\"), in all the values of the parameters that were calculated (\"parameters\"; those given in parameters stay fixed), or in all the combinations, with their instants and parameters (\"combinations\"), and say when, or in which one, the value is found.")),
		mcp.WithArray("params", mcp.WithNumberItems(),
			mcp.Description("Optional, instead of combination: the factor of each state (or of each step, when there are no states), in order.")),
	} {
		option(t)
	}
}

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

	describeTool := mcp.NewTool(
		"describe-results",
		mcp.WithDescription(
			"Say what the results are: their names and units, the states (load cases, vibration modes, positions of a load) that are added up with coefficients, the histories and sequences along the time or another axis, the parameters that the results depend on, the response spectra, and the combinations that there are. Call it before asking for a combination or an instant.",
		),
	)
	mcpServer.AddTool(forModel(describeTool), handleDescribe)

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
	)
	withSelection(&maxValueTool)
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
	)
	withSelection(&minValueTool)
	mcpServer.AddTool(forModel(minValueTool), handleMinValue)

	// Create and add the critical-value tool
	criticalValueTool := mcp.NewTool(
		"critical-value",
		mcp.WithDescription(
			"Get the critical value (the largest absolute value) of the indicated results",
		),
		mcp.WithArray(
			"result_names",
			mcp.WithStringItems(),
			mcp.Min(1),
			mcp.Required(),
		),
	)
	withSelection(&criticalValueTool)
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
		mcp.WithString("mesh",
			mcp.Description("Name of the mesh that the node is of, when the model has several (the first one with the result by default)"),
		),
		mcp.WithNumber("node_id",
			mcp.Description("ID of the node"),
			mcp.Required(),
		),
	)
	withSelection(&nodalValueTool)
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
		mcp.WithString("mesh",
			mcp.Description("Name of the mesh that the element is of, when the model has several (the first one with the result by default)"),
		),
		mcp.WithNumber("element_id",
			mcp.Description("ID of the element"),
			mcp.Required(),
		),
	)
	withSelection(&elemValueTool)
	mcpServer.AddTool(forModel(elemValueTool), handleElemValue)

	// Run server
	if err := server.ServeStdio(mcpServer); err != nil {
		log.Fatalf("Server error: %v", err)
	}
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

// readManifest reads manifest.json from S3 (through DuckDB's httpfs) or
// from disk.
func readManifest(db *sql.DB, path string) ([]byte, error) {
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

func quoteString(s string) string { return "'" + strings.ReplaceAll(s, "'", "''") + "'" }

func quoteIdentifier(s string) string { return `"` + strings.ReplaceAll(s, `"`, `""`) + `"` }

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
