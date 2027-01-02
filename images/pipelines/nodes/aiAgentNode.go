package nodes

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"pipelines/agentdata/graphtext"
	"pipelines/common"
	"pipelines/llmagent"
	"pipelines/llmusage"
	"pipelines/logger"
	"pipelines/message"
	"pipelines/utils"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/Ingenimax/agent-sdk-go/pkg/skill"
)

// AiAgentNode runs an AI agent (package llmagent, on agent-sdk-go): an
// LLM with the platform's MCP tools and the node's skills, which answers
// the prompts that reach the node and keeps each user's conversation in
// the digital twin's KV store.
//
// Settings that choose the agent's tools:
//   - "mcpServers": the MCP servers (aiAgentMcpServers); absent: all of
//     them, as before the setting existed.
//   - "skills": ["platform:<name>", "group:<name>"] (aiAgentSkills.go);
//     absent or empty: none.
type AiAgentNode struct {
	BaseNode

	// The slide of the digital twin's Viewer the last prompt came from:
	// the agent reads the FEM results of that slide's 3D model (""): the
	// first slide that has them). See promptSlide.
	femSlideMu sync.Mutex
	femSlide   string

	// the slide of the 3D Model panel the prompt sees (fem_solver__from_scene)
	femModelSlide string

	llm         common.LlmModel                      // the model of its organization that answers
	agentConfig llmagent.Config                      // channels and callbacks are set in Start
	stops       promptStops                          // the prompts that their users can stop (aiAgentStop.go)
	sendAnswer  func(common.Message, *logger.Logger) // nil: to the outputs
	agentIn     chan llmagent.Prompt
	agentOut    chan llmagent.Answer
	parentCtx   context.Context // the pipeline's: node restarts go through it

	// The running agent. It is replaced, with its MCP servers, when the
	// digital twin's FEM results appear, change or go, or the knowledge
	// base documents it may read change (see reloadIfToolsChanged).
	hostMu           sync.Mutex
	agentHost        *llmagent.Host
	blender          *blenderTurns   // the proxy of blender-mcp, when the node chose it (aiAgentBlenderTurns.go)
	hostDone         chan struct{}   // closed when agentHost's Run returns
	femResultsServer aiAgentServer   // without --results_path
	documentsServer  aiAgentServer   // without the knowledge base arguments
	tools            agentTools      // what agentHost was started with
	mcpSelected      map[string]bool // the "mcpServers" setting; nil: all

	// Skills (aiAgentSkills.go). skillLib is under hostMu (startHost
	// gives it to a new agent); the rest under skillsMu.
	skillRefs     []aiAgentSkillRef // the "skills" setting, fixed
	skillsMu      sync.Mutex
	skillsVersion string // of the chosen skills' files in the bucket; "" none there
	skillsChecked bool
	skillsWarned  bool
	skillLib      *skill.Library

	// The prompt being answered, to tell in the log where an agent is
	// stuck.
	pendingMu   sync.Mutex
	pendingUser string
	// pendingSender sent the prompt being answered: its answer goes back
	// to it (to the user's inbox for the web chat, see PublishNode).
	pendingSender *common.Sender
	pendingAt     time.Time // zero when no prompt is waiting for an answer
	// what the agent proposes to launch in this answer, and what was asked (aiAgentConfirm.go)
	pendingCards    []proposalCard
	pendingQuestion string
	largeJobs       map[string]largeJob

	// flowToolsSelected: the "flowTools" setting, the AI Tool nodes of the pipeline it may call; nil: all
	flowToolsSelected map[string]bool

	// bilingual chat: the translation of the turn being answered (aiAgentBilingual.go)
	translationMu   sync.Mutex
	translationUser string
	translation     *chatTurnTranslation

	// the attachments of the prompt being answered, by user (aiAgentAttachments.go)
	attachmentsMu      sync.Mutex
	pendingAttachments map[string][]utils.ChatAttachment
	// the secret of the handles of the tables attached to the chat; nil: no chat_data server (aiAgentTables.go)
	tableSecret []byte
	femTools    *femTools // nil: the node did not choose them
}

// How long before the log says that an agent is still busy: accepting a
// prompt (it is still starting its MCP servers, or answering the
// previous one) or answering it (the LLM or a tool has not replied).
const (
	aiAgentAcceptWarnAfter = 30 * time.Second
	aiAgentAnswerWarnEvery = 60 * time.Second
)

// aiAgentMcpServers are the MCP servers a node can choose (admin_api's
// skill/skillFormat.ts has the same list, for the editor). The tools are
// named <server>__<tool>: the system prompts use these names.
var aiAgentMcpServers = []string{
	"current_date", "calculate_expression1", "fem_results", "documents", "sensor_history", "asset_state", "asset_graph", "geo_data", "chat_data",
	femSolverServer, // in this process, and only for the nodes that choose it (aiAgentFem.go)
	blenderServer,   // only for the nodes that choose it, and with the platform's Blender service (aiAgentBlender.go)
	twinServer,      // in this process, and only for the nodes that choose it (aiAgentTwin.go)
}

// aiAgentOptInServer: a server that a node without the setting (all the servers) does not have; only when chosen
func aiAgentOptInServer(name string) bool {
	return name == femSolverServer || name == blenderServer || name == twinServer
}

// parseAiAgentMcpServers reads the node's "mcpServers" setting: nil when
// the node has none (all the servers), else the ones chosen. Unknown
// names are returned apart, for the log.
func parseAiAgentMcpServers(settings map[string]any) (selected map[string]bool, unknown []string) {
	list, ok := settings["mcpServers"].([]any)
	if !ok {
		return nil, nil
	}
	selected = map[string]bool{}
	for _, v := range list {
		name, _ := v.(string)
		known := slices.Contains(aiAgentMcpServers, name)
		if known {
			selected[name] = true
		} else {
			unknown = append(unknown, fmt.Sprint(v))
		}
	}
	return selected, unknown
}

// mcpChosen says whether the node uses an MCP server.
func (n *AiAgentNode) mcpChosen(name string) bool {
	return n.mcpSelected == nil && !aiAgentOptInServer(name) || n.mcpSelected[name]
}

// aiAgentServer is an MCP server of the node.
type aiAgentServer struct {
	command []string
	args    []string
	// env (KEY=VALUE) carries the tokens: not in the arguments, which any
	// process of the container can read (/proc/<pid>/cmdline) and the SDK
	// logs in debug mode; it masks the variables named *TOKEN*.
	env []string
	// hide: the tools of the server that are not offered (llmagent.ServerConfig.Hide)
	hide func(tool string) bool
}

// agentTools is what decides the agent's optional MCP servers:
// fem_results when the digital twin has FEM results (a server for each
// model of the slide with results: femServerName), documents when it may
// read documents of its group's knowledge base.
type agentTools struct {
	femSets     string // the FEM results of the slide of the last prompt (femSlide): []common.FemResultsSet in JSON
	femVersion  string // "" no FEM results
	docsVersion string // "" no documents
}

// femServerName is the name of the fem_results server of a model's FEM
// results (tools <name>__<tool>): fem_results for the FEM model
// common.DefaultFemModel, or for the FEM objects of the scene when that one
// is not there (the names of before several FEM models), femres_<name> for
// the others and fem_results_scene for those of the scene beside it. At
// most 64 characters with the tool's name.
func femServerName(model string, sets []common.FemResultsSet) string {
	switch model {
	case common.DefaultFemModel:
		return "fem_results"
	case "":
		for _, s := range sets {
			if s.Model == common.DefaultFemModel {
				return "fem_results_scene"
			}
		}
		return "fem_results"
	}
	return "femres_" + model
}

// femModelLabel is what the tools of a model's server say it is
func femModelLabel(model string) string {
	if model == "" {
		return "the FEM objects of the 3D scene of the slide"
	}
	return fmt.Sprintf("the FEM model %q of the slide", model)
}

// aiAgentDebug logs the agents' tool calls, arguments and results, and
// the LLM's requests, outside local mode too:
// PIPELINES_AI_AGENT_DEBUG=true.
func aiAgentDebug() bool {
	v, _ := strconv.ParseBool(os.Getenv("PIPELINES_AI_AGENT_DEBUG"))
	return v
}

func CreateAiAgentNode(ctx context.Context, node common.NodeData, fm common.Manager, p common.Pipeline) (*AiAgentNode, error) {
	orgId := p.GetOrgId()
	groupId := p.GetGroupId()
	orgLlmEnabled := fm.GetOrgLlmEnabled(orgId)
	groupLlmEnabled := fm.GetGroupLlmEnabled(groupId)

	if !(orgLlmEnabled && groupLlmEnabled) {
		fm.Log().Errorf("AI Agent Node %s: LLM functionality is not enabled for the organization or group", node.NodeUid)
		return nil, fmt.Errorf("LLM functionality is not enabled for the organization or group")
	}

	written, _ := node.Settings["llmModel"].(string)
	llm, err := common.PickLlmModel(fm.GetOrgLlmModels(orgId), written, nil, "", fm.GetDefaultLlmModel())
	if err != nil {
		fm.Log().Errorf("AI Agent Node %s: %v", node.NodeUid, err)
		return nil, err
	}

	// JSON numbers arrive as float64: the float32 assertion alone never
	// matched, and the default was always used.
	llmTemperature := fm.GetDefaultLlmTemperature()
	switch t := node.Settings["llmTemperature"].(type) {
	case float64:
		llmTemperature = float32(t)
	case float32:
		llmTemperature = t
	}

	var llmTopP float32 = 0.95
	llmTopPFloat64, ok := node.Settings["llmTopP"].(float64)
	if !ok {
		llmTopP = fm.GetDefaultLlmTopP()
	} else {
		llmTopP = float32(llmTopPFloat64)
	}

	systemPrompt, ok := node.Settings["systemPrompt"].(string)
	if !ok {
		fm.Log().Errorf("AiAgentNode %s: 'systemPrompt' setting is required and must be a non-empty string", node.NodeUid)
		return nil, fmt.Errorf("systemPrompt setting is required and must be a non-empty string")
	}

	logTopic := fm.GetTopicByTopicRef(p.GetAssetId(), p.GetDigitalTwinId(), "dtmlog")
	logSubject := utils.TopicToNatsSubject(logTopic.TopicType, logTopic.GroupUid, logTopic.TopicUid)

	mcpServersPath := fm.GetMcpServersPath()
	servers := map[string]aiAgentServer{}

	// The FEM results are queried straight from the bucket (Parquet,
	// written when the results were uploaded); the MCP server takes the
	// bucket's settings from the environment it inherits. It is added
	// when the agent starts, if the results are there (startHost).
	//
	// The documents server (doc_info) is added only when the digital twin
	// may read documents of its group's knowledge base (startHost).
	var femResultsServer, documentsServer aiAgentServer
	if fm.GetMode() == "local" {
		documentsServer = aiAgentServer{
			command: []string{filepath.Join(mcpServersPath, "doc_info", "doc_info")},
		}
		servers["current_date"] = aiAgentServer{
			command: []string{filepath.Join(mcpServersPath, "current_date", "current_date")},
		}
		servers["calculate_expression1"] = aiAgentServer{
			command: []string{"uv"},
			args: []string{
				"run",
				"--directory",
				filepath.Join(mcpServersPath, "mcp_calculate_server"),
				"server.py",
			},
		}
		femResultsServer = aiAgentServer{
			command: []string{filepath.Join(mcpServersPath, "fem_results", "fem_results")},
		}
	} else {
		documentsServer = aiAgentServer{
			command: []string{"/usr/local/bin/doc_info"},
		}
		servers["current_date"] = aiAgentServer{
			command: []string{"/usr/local/bin/current_date"},
		}
		servers["calculate_expression1"] = aiAgentServer{
			command: []string{"/opt/venv/bin/python"},
			args:    []string{"-m", "server"},
		}
		femResultsServer = aiAgentServer{
			command: []string{"/usr/local/bin/fem_results"},
		}
	}

	// The sensors' history and the assets' states of the digital twin's
	// group, and the geo sets of its slides (geo_data), read through pipelines' agent data endpoint with a token for
	// this digital twin (package agentdata): the servers get no database
	// credentials.
	// (what they give is what who asks may see, aiAgentReach.go)
	reach := &agentReach{fm: fm, p: p, limited: node.Limited}
	if url, token, ok := fm.AgentDataAccess(p.GetGroupId(), p.GetDigitalTwinId(), node.NodeUid, reach.now); ok {
		dataArgs := []string{
			"--data_url", url,
			"--group_id", p.GetGroupId(),
			"--digital_twin_id", p.GetDigitalTwinId(),
		}
		dataEnv := []string{"OSI4IOT_AGENTDATA_TOKEN=" + token}
		for _, name := range []string{"sensor_history", "asset_state", "asset_graph", "geo_data"} {
			bin := filepath.Join("/usr/local/bin", name)
			if fm.GetMode() == "local" {
				bin = filepath.Join(mcpServersPath, name, name)
			}
			servers[name] = aiAgentServer{command: []string{bin}, args: dataArgs, env: dataEnv}
		}
	}

	// The MCP servers and skills the node chose.
	mcpSelected, unknownServers := parseAiAgentMcpServers(node.Settings)

	// The tables attached to the chat (CSV, Excel), queried with DuckDB in the bucket's attachments folder of the
	// digital twin; the handles of the tables are signed with a secret of the node (aiAgentTables.go). The server
	// inherits the bucket's settings (MCP_S3_*), as fem_results; its charts go through the agent data endpoint.
	var tableSecret []byte
	if bucket := fm.GetS3BucketName(); bucket != "" && (mcpSelected == nil || mcpSelected["chat_data"]) {
		tableSecret = make([]byte, 32)
		if _, err := rand.Read(tableSecret); err != nil {
			return nil, fmt.Errorf("the secret of the chat tables: %w", err)
		}
		bin := "/usr/local/bin/chat_data"
		if fm.GetMode() == "local" {
			bin = filepath.Join(mcpServersPath, "chat_data", "chat_data")
		}
		srv := aiAgentServer{
			command: []string{bin},
			args: []string{"--prefix", "s3://" + bucket + "/" +
				utils.ChatAttachmentsDigitalTwinPrefix(p.GetOrgId(), p.GetGroupId(), p.GetDigitalTwinId())},
			env: []string{chatDataSecretEnv + "=" + hex.EncodeToString(tableSecret)},
		}
		if url, token, ok := fm.AgentDataAccess(p.GetGroupId(), p.GetDigitalTwinId(), node.NodeUid, reach.now); ok {
			srv.args = append(srv.args, "--data_url", url, "--group_id", p.GetGroupId(),
				"--digital_twin_id", p.GetDigitalTwinId())
			srv.env = append(srv.env, "OSI4IOT_AGENTDATA_TOKEN="+token)
		}
		servers["chat_data"] = srv
	}
	if srv, ok := blenderMcpServerFromEnv(fm.GetMode() == "local"); ok {
		servers[blenderServer] = srv
	} else if mcpSelected[blenderServer] {
		fm.Log().Warnf("AI Agent Node %s: MCP server blender chosen, but the platform has no Blender service (osi4iot service blender on)", node.NodeUid)
	}
	if len(unknownServers) > 0 {
		fm.Log().Warnf("AI Agent Node %s: unknown MCP servers ignored: %s", node.NodeUid, strings.Join(unknownServers, ", "))
	}
	skillRefs, invalidSkills := parseAiAgentSkills(node.Settings)
	if len(invalidSkills) > 0 {
		fm.Log().Warnf("AI Agent Node %s: invalid skills ignored (expected platform:<name> or group:<name>): %s",
			node.NodeUid, strings.Join(invalidSkills, ", "))
	}
	chosen := func(name string) bool { return mcpSelected == nil && !aiAgentOptInServer(name) || mcpSelected[name] }
	if !chosen("fem_results") {
		femResultsServer = aiAgentServer{}
	}
	if !chosen("documents") {
		documentsServer = aiAgentServer{}
	}

	// How the group's assets are organised, in the system prompt (the asset_graph tools give the rest)
	if _, ok := servers["asset_graph"]; ok && chosen("asset_graph") {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		if g, err := fm.AssetGraph(ctx, p.GetGroupId()); err == nil {
			if section := graphtext.PromptSection(g, graphtext.AssetUidOf(g, p.GetAssetId())); section != "" {
				systemPrompt = strings.TrimRight(systemPrompt, "\n") + "\n\n" + section
			}
		} else {
			fm.Log().Warnf("AI Agent Node %s: the asset graph of the group could not be read: %v", node.NodeUid, err)
		}
		cancel()
	}

	agentServers := map[string]llmagent.ServerConfig{}
	for name, srv := range servers {
		if chosen(name) {
			agentServers[name] = srv.config()
		}
	}

	// No max tokens: the providers use the model's own limit.
	agentConfig := llmagent.Config{
		Model:          llm.EngineName(),
		ProviderURL:    llm.ProviderURL,
		ProviderAPIKey: llm.APIKey,
		SystemPrompt:   systemPrompt,
		Temperature:    float64(llmTemperature),
		TopP:           float64(llmTopP),
		MCPServers:     agentServers,
		Debug:          fm.GetMode() == "local" || aiAgentDebug(),
		Log:            fm.Log(),
	}

	agent := &AiAgentNode{
		BaseNode: BaseNode{
			NodeUid:    node.NodeUid,
			Name:       node.Name,
			Xpos:       node.Xpos,
			Ypos:       node.Ypos,
			NumOutputs: node.NumOutputs,
			Settings:   node.Settings,
			Debug:      node.Debug,
			Type:       "AiAgent",
			LogSubject: logSubject,
			Fm:         fm,
			Pipeline:   p,
			Cancel:     nil,
			Ctx:        nil,
			status:     common.NodeStatusCreated,
		},
		llm:               llm,
		agentConfig:       agentConfig, // the configuration; channels and callbacks are set in Start
		femResultsServer:  femResultsServer,
		documentsServer:   documentsServer,
		mcpSelected:       mcpSelected,
		skillRefs:         skillRefs,
		flowToolsSelected: parseAiAgentFlowTools(node.Settings),
		tableSecret:       tableSecret,
	}
	if agent.mcpChosen(femSolverServer) {
		agent.femTools = newFemTools(func(c common.XYChart) (string, error) {
			return fm.DrawAgentChart(p.GetDigitalTwinId(), c)
		})
		agent.femTools.user = func() string {
			user, _ := agent.currentPromptUser()
			return user
		}
		agent.femTools.scene = agent.femScene
		agent.femTools.attached = agent.attachedFemModel
		// each model solved goes to the 3D viewer by itself
		agent.femTools.show = agent.showFemModel
		// the models too large for the time of a tool go to fem_runner
		agent.femTools.jobs = agent
		// Gemini does not take objects whose fields are not declared
		provider, _ := splitAgentModel(agentConfig.Model)
		agent.femTools.asText = provider == "google" || provider == "gemini"
	}
	reach.node.Store(agent)
	return agent, nil
}

// currentPromptUser is who asked the prompt being answered: the user name and verified sender, for the
// flows that the agent calls as tools (AI Tool nodes).
func (n *AiAgentNode) currentPromptUser() (string, *common.Sender) {
	n.pendingMu.Lock()
	defer n.pendingMu.Unlock()
	return n.pendingUser, n.pendingSender
}

func (s aiAgentServer) config() llmagent.ServerConfig {
	return llmagent.ServerConfig{
		Command: s.command[0],
		Args:    append(append([]string{}, s.command[1:]...), s.args...),
		Env:     s.env,
		Hide:    s.hide,
	}
}

// toolsCheckTimeout bounds each look for the optional tools: the bucket
// for the FEM results (one HEAD request), the database for the documents.
const toolsCheckTimeout = 10 * time.Second

// currentTools looks at what the agent's optional MCP servers depend on
// now. What could not be checked is taken from prev (the next prompt
// checks again).
func (n *AiAgentNode) currentTools(ctx context.Context, log *logger.Logger, prev agentTools) agentTools {
	p := n.Pipeline
	t := prev

	// Not checked for a server the node did not choose.
	if n.mcpChosen("fem_results") {
		femCtx, cancel := context.WithTimeout(ctx, toolsCheckTimeout)
		sets, err := n.Fm.FemResultsSets(femCtx, p.GetOrgId(), p.GetGroupId(), p.GetDigitalTwinId(), n.femSlideOf())
		cancel()
		if err != nil {
			log.Warnf("AiAgentNode %s: could not check the FEM results: %v", n.NodeUid, err)
		} else {
			t.femSets, t.femVersion = "", ""
			if len(sets) > 0 {
				encoded, _ := json.Marshal(sets)
				versions := make([]string, len(sets))
				for i, s := range sets {
					versions[i] = s.Model + "@" + s.Version
				}
				t.femSets, t.femVersion = string(encoded), strings.Join(versions, ";")
			}
		}
	}

	if n.mcpChosen("documents") {
		docsCtx, cancel := context.WithTimeout(ctx, toolsCheckTimeout)
		docs, err := n.Fm.KnowledgeDocumentsVersion(docsCtx, p.GetGroupId(), p.GetDigitalTwinId())
		cancel()
		if err != nil {
			log.Warnf("AiAgentNode %s: could not check the knowledge base documents: %v", n.NodeUid, err)
		} else {
			t.docsVersion = docs
		}
	}
	return t
}

// startHost creates and runs the agent, with the fem_results MCP server
// when the FEM results are there and the documents server when it may
// read documents. Called with hostMu held, or before the node runs.
func (n *AiAgentNode) startHost(log *logger.Logger, tools agentTools) ([]string, error) {
	cfg := n.agentConfig
	cfg.Input = n.agentIn
	cfg.Output = n.agentOut
	cfg.GetHistory = n.agentHistory
	cfg.SaveTurn = n.saveAgentTurn
	// the AI Tool nodes of the pipeline, read at each prompt, and the finite element tools
	cfg.LocalTools = n.localTools
	cfg.MCPServers = make(map[string]llmagent.ServerConfig, len(n.agentConfig.MCPServers)+1)
	maps.Copy(cfg.MCPServers, n.agentConfig.MCPServers)
	if tools.femVersion != "" && len(n.femResultsServer.command) > 0 {
		var sets []common.FemResultsSet
		_ = json.Unmarshal([]byte(tools.femSets), &sets)
		for _, set := range sets {
			srv := n.femResultsServer
			srv.args = []string{"--results_path", set.URI, "--model", femModelLabel(set.Model)}
			cfg.MCPServers[femServerName(set.Model, sets)] = srv.config()
		}
	}
	// The documents of the knowledge base this digital twin may read:
	// listed and searched through pipelines' loopback endpoint, with a
	// token valid for this digital twin only; read from the bucket.
	p := n.Pipeline
	if url, token, ok := n.Fm.KnowledgeAccess(p.GetGroupId(), p.GetDigitalTwinId()); ok &&
		tools.docsVersion != "" && len(n.documentsServer.command) > 0 {
		srv := n.documentsServer
		srv.args = []string{
			"--prefix", n.Fm.KnowledgeS3Prefix(p.GetOrgId(), p.GetGroupId()),
			"--group_id", p.GetGroupId(),
			"--digital_twin_id", p.GetDigitalTwinId(),
			"--knowledge_url", url,
		}
		srv.env = []string{"OSI4IOT_KNOWLEDGE_TOKEN=" + token}
		cfg.MCPServers["documents"] = srv.config()
	}

	if srv, ok := cfg.MCPServers[blenderServer]; ok {
		if n.blender == nil {
			b, err := n.newBlenderTurns(log)
			if err != nil {
				return nil, err
			}
			n.blender = b
		}
		srv.Env = append(append([]string{}, srv.Env...), n.blender.env()...)
		cfg.MCPServers[blenderServer] = srv
		cfg.Turn = n.blender.turn
	}

	host, err := llmagent.New(n.Ctx, cfg)
	if err != nil {
		return nil, err
	}
	host.SetSkills(n.skillLib) // the ones loaded so far (reloadSkillsIfChanged)
	done := make(chan struct{})
	n.agentHost, n.hostDone, n.tools = host, done, tools

	parentCtx := n.parentCtx
	n.wg.Go(func() {
		defer close(done)
		defer log.Infof("AI agent goroutine terminated for UID: %s", n.NodeUid)

		if err := host.Run(); err != nil {
			// Canceled: the node stopped, or this agent was replaced.
			if errors.Is(err, context.Canceled) {
				log.Infof("AI agent stopped gracefully due to context cancellation")
				return
			}
			n.handleAgentFailure(err)
			host.Close()
			n.Cancel()
			common.Go(log, "restart of node "+n.NodeUid, func() {
				_ = n.Pipeline.RestartNode(parentCtx, n.NodeUid)
			})
		}
	})

	names := make([]string, 0, len(cfg.MCPServers))
	for name := range cfg.MCPServers {
		names = append(names, name)
	}
	sort.Strings(names)
	return names, nil
}

// reloadIfToolsChanged restarts the agent, and so its MCP servers, when
// since it started the digital twin's FEM results have appeared, changed
// or gone (the node may start before pipelines has converted them, and
// the fem_results server reads the results it was started with) or the
// set of knowledge base documents it may read has changed (chosen in the
// digital twin; the knowledge base enabled or disabled). Checked before
// each prompt (a HEAD request to the bucket, a query to the database)
// and only while no prompt is being answered; the conversations are kept
// (KV store). A change of titles needs no restart: they are read when
// the documents are listed.
func (n *AiAgentNode) reloadIfToolsChanged(log *logger.Logger) {
	n.hostMu.Lock()
	defer n.hostMu.Unlock()

	prev := n.tools
	tools := n.currentTools(n.Ctx, log, prev)
	if tools == prev {
		return
	}
	n.pendingMu.Lock()
	busy := !n.pendingAt.IsZero()
	n.pendingMu.Unlock()
	if busy {
		return // checked again with the next prompt
	}

	if n.agentHost != nil {
		n.agentHost.Close()
		// The old agent must not take the next prompt.
		select {
		case <-n.hostDone:
		case <-time.After(30 * time.Second):
			log.Warnf("AiAgentNode %s: the previous AI agent is slow to stop", n.NodeUid)
		}
	}
	names, err := n.startHost(log, tools)
	if err != nil {
		log.Errorf("AiAgentNode %s: failed to restart the AI agent: %v", n.NodeUid, err)
		n.handleAgentFailure(err)
		n.Cancel()
		common.Go(log, "restart of node "+n.NodeUid, func() { _ = n.Pipeline.RestartNode(n.parentCtx, n.NodeUid) })
		return
	}
	log.Infof("AiAgentNode %s: %s, AI agent restarted (MCP servers: %s)",
		n.NodeUid, toolsChange(prev, tools), strings.Join(names, ", "))
}

// toolsChange says what changed between two agentTools, for the log.
func toolsChange(prev, now agentTools) string {
	var changes []string
	if prev.femVersion != now.femVersion {
		switch {
		case prev.femVersion == "":
			changes = append(changes, "FEM results available")
		case now.femVersion == "":
			changes = append(changes, "FEM results removed")
		default:
			changes = append(changes, "FEM results updated")
		}
	}
	if prev.docsVersion != now.docsVersion {
		switch {
		case prev.docsVersion == "":
			changes = append(changes, "knowledge base documents available")
		case now.docsVersion == "":
			changes = append(changes, "no knowledge base documents")
		default:
			changes = append(changes, "knowledge base documents changed")
		}
	}
	if len(changes) == 0 {
		return "tools changed"
	}
	return strings.Join(changes, ", ")
}

func (n *AiAgentNode) Start(ctx context.Context, log *logger.Logger, needReinitialization bool) {
	if n.GetStatus() == common.NodeStatusRunning {
		log.Infof("AiAgentNode %s is already running", n.NodeUid)
		return
	}

	// A fresh context and channels on every start (restarts too).
	nodeCtx, nodeCancel := context.WithCancel(ctx)
	n.Ctx = nodeCtx
	n.Cancel = nodeCancel
	n.parentCtx = ctx
	n.agentIn = make(chan llmagent.Prompt)
	n.agentOut = make(chan llmagent.Answer)

	// The skills first, so the agent starts with them. Without an answer
	// from the bucket it starts without them; the next prompt checks again.
	n.reloadSkillsIfChanged(log)

	// Without an answer from the bucket (or the database) the agent
	// starts without fem_results (or documents); the next prompt checks
	// again.
	tools := n.currentTools(nodeCtx, log, agentTools{})
	n.hostMu.Lock()
	serverNames, err := n.startHost(log, tools)
	n.hostMu.Unlock()
	if err != nil {
		log.Errorf("AiAgentNode %s: failed to create the AI agent: %v", n.NodeUid, err)
		n.Cancel()
		n.SetStatus(common.NodeStatusError)
		return
	}

	n.SetStatus(common.NodeStatusRunning)
	log.Infof("Starting AiAgentNode with UID: %s (model %s, MCP servers: %s)",
		n.NodeUid, n.agentConfig.Model, strings.Join(serverNames, ", "))

	n.handleInputWires(log, n.sendPrompt)
	n.handleAgentAnswers(log)
	n.listenStops(log)
	n.listenConfirmations(log)
	n.watchPendingPrompt(log)
}

// sendPrompt hands a prompt to the agent. The agent takes it when it is
// ready: after starting its MCP servers, and after answering the
// previous prompt. Until then this waits, saying so in the log, and
// gives up if the node stops or the user stops the prompt.
func (n *AiAgentNode) sendPrompt(prompt llmagent.Prompt, sender *common.Sender, log *logger.Logger) error {
	if n.GetStatus() != common.NodeStatusRunning {
		log.Infof("AiAgentNode %s stopped during delay, discarding message", n.NodeUid)
		prompt.Done()
		return nil
	}

	log.Infof("AiAgentNode %s: prompt from %s received (%d characters)", n.NodeUid, prompt.UserName, len(prompt.Text))
	n.reloadIfToolsChanged(log)
	n.reloadSkillsIfChanged(log)
	return n.deliver(prompt, sender, log)
}

// deliver waits until the agent takes the prompt.
func (n *AiAgentNode) deliver(prompt llmagent.Prompt, sender *common.Sender, log *logger.Logger) error {
	waitingSince := time.Now()
	warn := time.NewTicker(aiAgentAcceptWarnAfter)
	defer warn.Stop()
	in := n.agentIn
	if prompt.Ctx.Err() != nil {
		in = nil // already stopped: the agent must not take it
	}
	for {
		select {
		case in <- prompt:
			n.pendingMu.Lock()
			n.pendingUser, n.pendingAt, n.pendingSender = prompt.UserName, time.Now(), sender
			n.pendingCards, n.pendingQuestion = nil, prompt.Text
			n.pendingMu.Unlock()
			if waited := time.Since(waitingSince); waited > time.Second {
				log.Infof("AiAgentNode %s: prompt from %s accepted by the agent after %s", n.NodeUid, prompt.UserName, waited.Round(time.Second))
			}
			return nil
		case <-prompt.Ctx.Done():
			prompt.Done()
			if promptStopped(prompt.Ctx) {
				log.Infof("AiAgentNode %s: the prompt from %s was stopped before the agent took it", n.NodeUid, prompt.UserName)
				n.sendStopped(sender, log)
				return nil
			}
			log.Infof("AiAgentNode %s stopped, discarding the prompt from %s", n.NodeUid, prompt.UserName)
			return nil
		case <-warn.C:
			n.pendingMu.Lock()
			busyUser, busySince := n.pendingUser, n.pendingAt
			n.pendingMu.Unlock()
			if !busySince.IsZero() {
				log.Warnf("AiAgentNode %s: prompt from %s waiting %s: the agent is still answering %s (for %s)",
					n.NodeUid, prompt.UserName, time.Since(waitingSince).Round(time.Second), busyUser, time.Since(busySince).Round(time.Second))
			} else {
				log.Warnf("AiAgentNode %s: prompt from %s waiting %s: the agent is not ready yet (still starting its MCP servers?)",
					n.NodeUid, prompt.UserName, time.Since(waitingSince).Round(time.Second))
			}
		}
	}
}

// watchPendingPrompt says in the log, every aiAgentAnswerWarnEvery, that
// a prompt is still unanswered: the LLM or one of the tools it called
// has not replied.
func (n *AiAgentNode) watchPendingPrompt(log *logger.Logger) {
	n.wg.Go(func() {
		ticker := time.NewTicker(aiAgentAnswerWarnEvery)
		defer ticker.Stop()
		for {
			select {
			case <-n.Ctx.Done():
				return
			case <-ticker.C:
				n.pendingMu.Lock()
				user, since := n.pendingUser, n.pendingAt
				n.pendingMu.Unlock()
				if !since.IsZero() && time.Since(since) >= aiAgentAnswerWarnEvery {
					log.Warnf("AiAgentNode %s: still answering %s after %s (waiting for the LLM or a tool; PIPELINES_AI_AGENT_DEBUG=true shows which)",
						n.NodeUid, user, time.Since(since).Round(time.Second))
				}
			}
		}
	})
}

// answered clears the pending prompt and returns who sent it and how
// long it took.
func (n *AiAgentNode) answered() (string, *common.Sender, time.Duration) {
	n.pendingMu.Lock()
	defer n.pendingMu.Unlock()
	user, since, sender := n.pendingUser, n.pendingAt, n.pendingSender
	n.pendingUser, n.pendingAt, n.pendingSender = "", time.Time{}, nil
	if since.IsZero() {
		return user, sender, 0
	}
	return user, sender, time.Since(since)
}

// anonymousChatUser asks the prompts that come without a sender (a
// message published to the sim2llm topic itself, whose "userName" field
// anyone could write): they are answered without a conversation, which
// is neither read nor kept.
const anonymousChatUser = "unknown"

func (n *AiAgentNode) handleInputWires(log *logger.Logger, processor func(llmagent.Prompt, *common.Sender, *logger.Logger) error) {
	nodeInputWires := n.GetNodeInputWires()
	if len(nodeInputWires) == 0 {
		return
	}

	for i, wire := range nodeInputWires {
		n.wg.Add(1)
		go func(channelIndex int, inputWire *common.Wire) {
			defer n.wg.Done()
			defer func() {
				log.Infof("Node channel %s goroutine terminated for UID: %s", channelIndex, n.NodeUid)
			}()

			for {
				select {
				case <-n.Ctx.Done():
					log.Infof("Stopping Node channel %s with UID: %s", channelIndex, n.NodeUid)
					return
				case msg, ok := <-inputWire.Channel:
					if !ok {
						log.Infof("Channel %d closed for Node with UID: %s", channelIndex, n.NodeUid)
						return
					}

					// an action ends when the agent has the question: its answer comes later, by itself
					msg.GetRun().Release()
					if n.GetStatus() != common.NodeStatusRunning {
						log.Infof("Node %s not running, discarding message on channel %s", n.NodeUid, channelIndex)
						continue
					}

					// the prompt of one message: a panic in it is its error, not the end of the node's input
					func() {
						var err error
						defer func() {
							if err != nil {
								n.HandleError(err)
							}
						}()
						defer common.Recovered(&err, log, "node "+n.Type+" "+n.NodeUid)
						// who asks: the sender pipelines knows (the user of the
						// per-user sim2llm subject, the Telegram chat...), never
						// the "userName" of the payload
						var text string
						userName := anonymousChatUser
						sender := msg.GetSender()
						if sender != nil && sender.User != "" {
							userName = sender.User
						} else {
							sender = nil
							log.Warnf("AiAgentNode %s: prompt without a known sender (not sent on the user's own %s.<user>.sim2llm... subject), answered without a conversation",
								n.NodeUid, utils.UserChatSubjectPrefix)
						}
						text, ok = msg.GetStringFromPayload("message")
						if !ok || text == "" {
							text = "no prompt"
						}
						// the organization or the group reached its monthly LLM token limit: the answer says so, nothing goes to the provider
						if refusal := n.llmLimitReached(); refusal != "" {
							log.Warnf("AiAgentNode %s: prompt of %s not sent: the LLM token limit was reached", n.NodeUid, userName)
							out := message.NewMessageFromPayload(utils.CreateCommonMessage(utils.ParseMessage(refusal), nil))
							out.SetSender(sender)
							n.sendToOutputs(out, log)
							return
						}
						// The user's time zone: the chat sends it; else the group's.
						userZone, _ := msg.GetStringFromPayload("timeZone")
						// what the chat's 3D viewer holds, so that uiOpts name it exactly
						viewer, _ := msg.GetFieldFromPayload("viewer")
						// the FEM results the agent reads: those of the slide the
						// prompt comes from (sent before reloadIfToolsChanged looks)
						n.setFemSlide(promptSlide(msg.GetFieldFromPayload, viewer))
						n.setFemModelSlide(promptModelSlide(msg.GetFieldFromPayload, viewer))
						// the model of fem_solver that the viewer shows, if it is one (model_id "shown"); none: forgotten
						femModel, _ := msg.GetFieldFromPayload("femModel")
						n.femTools.setShown(userName, femModel)
						// the prompt ends when the user stops it
						promptCtx, done := n.stops.begin(n.Ctx, sender)
						// files attached to the question: read once here, by the image model (aiAgentAttachments.go)
						rawAttachments, _ := msg.GetFieldFromPayload("attachments")
						attachments := utils.ParseChatAttachments(rawAttachments)
						if len(attachments) > 0 {
							if text == "no prompt" {
								text = ""
							}
							text = withAttachments(text, n.withTableHandles(userName, n.readAttachments(promptCtx, userName, text, attachments, log)))
						}
						n.setPendingAttachments(userName, attachments)
						prompt := llmagent.Prompt{Ctx: promptCtx, Done: done, UserName: userName, Text: text, TimeZone: n.promptTimeZone(userZone),
							Slide:   promptModelSlide(msg.GetFieldFromPayload, viewer),
							Context: llmagent.ViewerContext(viewer) + n.femTools.context(userName, llmagent.ViewerHasSimulator(viewer))}
						if err := processor(prompt, sender, log); err != nil {
							n.HandleError(err)
						}
					}()
				}
			}
		}(i, wire)
	}
}

func (n *AiAgentNode) handleAgentAnswers(log *logger.Logger) {
	n.wg.Go(func() {
		defer log.Infof("AI agent answer handler terminated for UID: %s", n.NodeUid)

		for {
			select {
			case <-n.Ctx.Done():
				log.Infof("Stopping AI agent answer handler for Node with UID: %s", n.NodeUid)
				return
			case answer, ok := <-n.agentOut:
				if !ok {
					log.Infof("Agent output closed for Node with UID: %s", n.NodeUid)
					return
				}
				func() {
					defer common.Survive(log, "node "+n.Type+" "+n.NodeUid)
					n.handleAgentAnswer(answer, log)
				}()
			}
		}
	})
}

// handleAgentAnswer sends an answer to the node's outputs. An error (a
// failed or timed-out prompt) does not restart the node: the agent is
// still working, so the user gets the error as the answer and the
// pipeline log records it.
func (n *AiAgentNode) handleAgentAnswer(answer llmagent.Answer, log *logger.Logger) {
	cards := n.takeCards()
	user, sender, took := n.answered()
	providerType, modelID := splitAgentModel(n.agentConfig.Model)
	n.recordLlmUsage(llmusage.SourceAIAgent, user, providerType, modelID, answer.Metered)
	calls := toolCalls(answer.ToolCalls)
	tools := make([]string, 0, len(calls))
	for _, c := range calls {
		tools = append(tools, c.ToolName)
	}

	text := answer.Message
	if answer.Stopped {
		log.Infof("AiAgentNode %s: prompt from %s stopped by the user after %s (tools: %s)", n.NodeUid, user, took.Round(time.Millisecond), strings.Join(tools, ", "))
		n.takeTranslation(user)
		n.sendStopped(sender, log)
		return
	}
	if !answer.OK {
		log.Errorf("AiAgentNode %s: prompt from %s failed after %s: %s", n.NodeUid, user, took.Round(time.Millisecond), answer.Message)
		n.publishAgentLog("error", "AI agent error", "The AI agent could not answer: "+answer.Message)
		text = "Error: " + answer.Message
	} else {
		// what was measured of all the prompt's requests to the provider (see llmusage)
		usage := ""
		if m := answer.Metered; !m.Empty() {
			usage = fmt.Sprintf(", %d requests, tokens in/out %d/%d", m.Requests, m.InputTokens, m.OutputTokens)
		} else {
			usage = ", no usage measured"
		}
		log.Infof("AiAgentNode %s: answered %s in %s (tools: %s%s)", n.NodeUid, user, took.Round(time.Millisecond), strings.Join(tools, ", "), usage)
	}

	parsed := utils.ParseMessage(text)
	payload := utils.CreateCommonMessage(parsed, calls)
	if charts := n.answerCharts(answer.ToolCalls, log); len(charts) > 0 {
		payload["charts"] = charts
	}
	if len(cards) > 0 && answer.OK {
		payload["confirmations"] = cards
	}
	if tr, ok := n.takeTranslation(user); ok && answer.OK {
		if tr.Answer != nil {
			payload["translation"] = tr.Answer
		}
		if tr.Question != nil {
			payload["questionTranslation"] = tr.Question
		}
	}
	outMsg := message.NewMessageFromPayload(payload)
	outMsg.SetSender(sender)
	n.sendToOutputs(outMsg, log)
}

// promptTimeZone is the time zone of a question: the user's (the chat
// sends the browser's), else the group's, else UTC.
func (n *AiAgentNode) promptTimeZone(userZone string) string {
	groupZone := ""
	if group := n.Fm.GetGroup(n.Pipeline.GetGroupId()); group != nil {
		groupZone = group.Timezone
	}
	return llmagent.ResolveTimeZone(userZone, groupZone)
}

const (
	// maxAnswerCharts and maxAnswerChartBytes bound the images of an
	// answer: the chat gets it as one NATS message (1 MB at most).
	maxAnswerCharts     = 4
	maxAnswerChartBytes = 600 << 10
)

var chartIdRe = regexp.MustCompile(`chart_[0-9a-f]{24}`)

// chartIDs are the charts the sensor_history tools (sensor-chart,
// sensor-spectrum, sensor-distribution…), chat_data's table-chart and
// fem_solver's chart drew for an answer, in order.
func chartIDs(calls []llmagent.ToolCall) []string {
	var ids []string
	for _, c := range calls {
		drawn := strings.HasPrefix(c.ToolName, "sensor_history__") || c.ToolName == "chat_data__table-chart" ||
			c.ToolName == femToolPrefix+"chart" || c.ToolName == blenderPreviewTool
		if !drawn || c.Result == "" {
			continue
		}
		if id := chartIdRe.FindString(c.Result); id != "" {
			ids = append(ids, id)
		}
	}
	return ids
}

// answerCharts takes the charts drawn for an answer, to send them with it.
func (n *AiAgentNode) answerCharts(calls []llmagent.ToolCall, log *logger.Logger) []common.ChatChart {
	var charts []common.ChatChart
	total := 0
	for _, id := range chartIDs(calls) {
		chart, ok := n.Fm.TakeAgentChart(n.Pipeline.GetDigitalTwinId(), id)
		if !ok {
			log.Warnf("AiAgentNode %s: chart %s is no longer available", n.NodeUid, id)
			continue
		}
		if len(charts) >= maxAnswerCharts || total+len(chart.Data) > maxAnswerChartBytes {
			log.Warnf("AiAgentNode %s: chart %q not sent: an answer carries at most %d charts (%d KB)",
				n.NodeUid, chart.Title, maxAnswerCharts, maxAnswerChartBytes>>10)
			continue
		}
		total += len(chart.Data)
		charts = append(charts, chart)
	}
	return charts
}

func toolCalls(calls []llmagent.ToolCall) []utils.ToolCall {
	out := make([]utils.ToolCall, 0, len(calls))
	for _, c := range calls {
		out = append(out, utils.ToolCall{ToolName: c.ToolName, Args: c.Args})
	}
	return out
}

// agentHistory gives the agent a user's stored conversation.
func (n *AiAgentNode) agentHistory(userName string) []llmagent.HistoryMessage {
	if userName == anonymousChatUser {
		return nil
	}
	kvStore, _ := n.GetDigitalTwinKvStore(n.GetDigitalTwinId())
	if kvStore == nil {
		return nil
	}
	stored := utils.GetChatMessages(n.Ctx, n.Fm.Log(), kvStore, userName, n.GetOrgHash(), n.GetDigitalTwinUid())
	history := make([]llmagent.HistoryMessage, 0, len(stored))
	for _, m := range stored {
		// what was read in the attachments of a question goes with it (the chat only shows the question)
		history = append(history, llmagent.HistoryMessage{Role: m.Role,
			Content: withAttachments(m.Content, n.withTableHandles(userName, m.AttachmentText))})
	}
	return history
}

// saveAgentTurn stores a prompt and its answer: the user message, the
// assistant message, the tool calls of the answer and its charts (each
// image under its own key of the digital twin's KV store, so that the
// conversation shows them again when it is opened).
func (n *AiAgentNode) saveAgentTurn(userName, prompt, answer string, calls []llmagent.ToolCall) error {
	// the question and, apart, what was read in its attachments (aiAgentAttachments.go)
	prompt, attachmentText := splitAttachments(prompt)
	attachmentText = n.withTablePlaceholders(userName, attachmentText) // the handles change when the node restarts
	attachments := n.takePendingAttachments(userName)
	// bilingual chat: the turn in the other language, kept with it and sent with the answer
	tr, translated := n.translateTurn(userName, prompt, answer)
	if translated {
		n.keepTranslation(userName, tr)
	}
	if userName == anonymousChatUser {
		return nil
	}
	kvStore, err := n.GetDigitalTwinKvStore(n.GetDigitalTwinId())
	if err != nil {
		return err
	}
	var refs []utils.ChartRef
	total := 0
	for _, id := range chartIDs(calls) {
		chart, ok := n.Fm.PeekAgentChart(n.Pipeline.GetDigitalTwinId(), id)
		if !ok || len(refs) >= maxAnswerCharts || total+len(chart.Data) > maxAnswerChartBytes {
			continue // not sent with the answer either (answerCharts)
		}
		if err := utils.SaveChatChart(n.Ctx, kvStore, userName, n.GetOrgHash(), n.GetDigitalTwinUid(), chart); err != nil {
			n.Fm.Log().Errorf("AiAgentNode %s: chart %s not kept with the conversation: %v", n.NodeUid, id, err)
			continue
		}
		total += len(chart.Data)
		refs = append(refs, utils.ChartRef{ID: chart.ID, Title: chart.Title})
	}
	messages := []utils.StoredMessage{
		{Role: "user", Content: prompt, Translation: tr.Question, Attachments: attachments, AttachmentText: attachmentText},
		{Role: "assistant", Content: answer, Translation: tr.Answer},
	}
	err = utils.SaveChatMessages(
		n.Ctx,
		n.Fm.Log(),
		kvStore,
		userName,
		n.GetOrgHash(),
		n.GetDigitalTwinUid(),
		n.Fm.GetMaxChatMessagesPerUser(),
		messages,
		[][]utils.ToolCall{nil, toolCalls(calls)},
		[][]utils.ChartRef{nil, refs},
	)
	if err != nil {
		n.Fm.Log().Errorf("Failed to save chat messages for user %s: %v", userName, err)
	}
	return err
}

func (n *AiAgentNode) publishAgentLog(level, description, text string) {
	if n.LogSubject == "" {
		return
	}
	logData := common.PipelineLog{
		Level:       level,
		Component:   "node",
		Name:        n.Name,
		Uid:         n.NodeUid,
		Description: description,
		Message:     text,
	}
	if logJSON, err := json.Marshal(logData); err == nil {
		n.Fm.NatsPublish(n.LogSubject, logJSON)
	} else {
		n.Fm.Log().Errorf("Failed to marshal log data for node %s: %v", n.NodeUid, err)
	}
}

// handleAgentFailure records that the agent itself stopped (not a
// prompt): the node is restarted.
func (n *AiAgentNode) handleAgentFailure(err error) {
	n.SetStatus(common.NodeStatusError)
	n.Fm.Log().Errorf("AiAgentNode %s: the AI agent stopped: %v", n.NodeUid, err)
	n.publishAgentLog("error", "AI agent failure",
		"An unexpected error has occurred in the AI Agent.\n The node is going to be restarted automatically.")
}

func (n *AiAgentNode) Stop(log *logger.Logger) {
	if n.GetStatus() == common.NodeStatusStopped {
		log.Infof("AiAgentNode %s is already stopped", n.NodeUid)
		return
	}

	log.Infof("Stopping AiAgentNode %s", n.NodeUid)

	n.hostMu.Lock()
	if n.agentHost != nil {
		n.agentHost.Close() // stops the MCP servers before the context ends
	}
	n.hostMu.Unlock()
	if n.Cancel != nil {
		n.Cancel()
	}
	n.wg.Wait()
	n.hostMu.Lock()
	if n.blender != nil {
		n.blender.close()
		n.blender = nil
	}
	n.hostMu.Unlock()
	n.SetStatus(common.NodeStatusStopped)

	log.Infof("AiAgentNode %s stopped successfully", n.NodeUid)
}

func (n *AiAgentNode) GetName() string {
	return n.Name
}

// SlideField is the reserved field of a message that names the slide of
// the digital twin's Viewer it belongs to (no simulation parameter can
// have that name: they are letters, digits, "_", "." and "-").
const SlideField = "$slide"

// slideIdPattern is the shape of a model's scope (admin_api MODEL_SCOPE):
// a slide's id, or "<slideId>:<frameId>" for the model of a frame of its
// canvas.
var slideIdPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,40}(?::[A-Za-z0-9_-]{1,40})?$`)

// promptSlide is the slide a prompt comes from: the "$slide" field of the
// message, else the slide the chat's Viewer shows ("slide" of its
// "viewer" field); "" none.
func promptSlide(field func(string) (any, bool), viewer any) string {
	if v, ok := field(SlideField); ok {
		if s, ok := v.(string); ok && slideIdPattern.MatchString(s) {
			return s
		}
	}
	if m, ok := viewer.(map[string]any); ok {
		if s, ok := m["slide"].(string); ok && slideIdPattern.MatchString(s) {
			return s
		}
	}
	return ""
}

// promptModelSlide is where a scene built in the chat goes (blender__save_scene_to_slide): the 3D Model panel in
// sight ("modelSlide" of the viewer, also when it has no model yet), else the slide of the prompt (promptSlide,
// which the viewer gives only when it shows a model).
func promptModelSlide(field func(string) (any, bool), viewer any) string {
	if m, ok := viewer.(map[string]any); ok {
		if s, ok := m["modelSlide"].(string); ok && slideIdPattern.MatchString(s) {
			return s
		}
	}
	return promptSlide(field, viewer)
}

func (n *AiAgentNode) setFemSlide(slide string) {
	n.femSlideMu.Lock()
	n.femSlide = slide
	n.femSlideMu.Unlock()
}

// setFemModelSlide keeps the slide of the 3D Model panel the prompt sees (promptModelSlide): its scene is the one
// fem_solver__from_scene reads.
func (n *AiAgentNode) setFemModelSlide(slide string) {
	n.femSlideMu.Lock()
	n.femModelSlide = slide
	n.femSlideMu.Unlock()
}

func (n *AiAgentNode) femModelSlideOf() string {
	n.femSlideMu.Lock()
	defer n.femSlideMu.Unlock()
	return n.femModelSlide
}

func (n *AiAgentNode) femSlideOf() string {
	n.femSlideMu.Lock()
	defer n.femSlideMu.Unlock()
	return n.femSlide
}
