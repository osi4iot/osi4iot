// asset_graph is the MCP server that gives a digital twin's AI agents the
// asset graph of its group (docs/grafo_assets.md): its folders, assets and
// subassets, devices, topics and sensors, what contains what and which
// sensors measure which assets. Read only.
//
// Usage: OSI4IOT_AGENTDATA_TOKEN=… asset_graph
//
//	--data_url http://127.0.0.1:7072/v1/agentdata --group_id 1 --digital_twin_id 5
//
// pipelines starts it (nodes/aiAgentNode.go) with a token valid for this
// digital twin only; it reads through pipelines' agent data endpoint
// (package agentdata), which asks admin_api for the graph of the digital
// twin's group.
package main

import (
	"context"
	"log"
	"strings"

	"github.com/mark3labs/mcp-go/mcp"
	"github.com/mark3labs/mcp-go/server"

	"pipelines/agentdata/client"
	"pipelines/agentdata/graphtext"
)

const (
	overviewMax = 6000
	listMax     = 200
)

type tools struct {
	c *client.Client
}

func main() {
	t := &tools{c: client.FromFlags()}

	s := server.NewMCPServer(
		"asset_graph",
		"1.0.0",
		server.WithToolCapabilities(true),
		server.WithInstructions("The asset graph of the digital twin's group: folders, assets and subassets, "+
			"devices, topics and sensors, what contains what and which sensors measure which assets."),
	)

	s.AddTool(mcp.NewTool("graph-overview",
		mcp.WithDescription("An overview of the asset graph of the digital twin's group: how many assets "+
			"(and subassets), folders, devices, topics and sensors there are, and the tree of folders and assets "+
			"with the devices and sensors of each asset counted. The digital twin's own asset is marked. A root "+
			"asset may hold subassets (a fleet of trucks under its company, the machines of a line), arranged in "+
			"folders that only classify them; subassets have no digital twin of their own: the twin of their root "+
			"asset looks after them. Use it first to understand how the group is organised."),
	), t.overview)

	s.AddTool(mcp.NewTool("list-nodes",
		mcp.WithDescription("List the nodes of the asset graph, each with its kind, name, node uid and path of "+
			"folders and assets above it. Filter by kind, by the node they are under (all levels below it) and by "+
			"text in the name or uid. Use it to find the subassets in a folder, the sensors of an asset or a "+
			"node by name."),
		mcp.WithString("kind", mcp.Description("Only nodes of this kind: folder, asset, device, topic or sensor; empty: any")),
		mcp.WithString("under", mcp.Description(
			"Only the nodes below this one: its node uid, the uid of its asset, device, topic or sensor, its path (North/Electric/Taxi 0123: the last levels are enough), or a name no other node has; "+
				"'current' for the digital twin's asset; empty: the whole graph")),
		mcp.WithString("query", mcp.Description("Only nodes whose name or uid (of the asset, device, topic or sensor) contains this text (any case)")),
	), t.list)

	s.AddTool(mcp.NewTool("get-node",
		mcp.WithDescription("One node of the asset graph: what it is, where it is (its path), what it holds, and "+
			"for an asset whether it is a subasset, has a digital twin, its position or base, and the sensors "+
			"that measure it; for a sensor, the asset it measures."),
		mcp.WithString("node", mcp.Required(), mcp.Description(
			"The node: its node uid, the uid of its asset, device, topic or sensor, its path (North/Electric/Taxi 0123: the last levels are enough), or a name no other node has, as list-nodes shows them; "+
				"'current' for the digital twin's asset")),
	), t.get)

	s.AddTool(mcp.NewTool("impact",
		mcp.WithDescription("What hangs from a node of the asset graph or depends on it. For a device or a topic: "+
			"the topics and sensors left without data if it stops sending, the commands that would not reach it, "+
			"and the assets those sensors measure. For a sensor: the asset that loses its measurement. For an asset "+
			"or a folder: its subassets, folders, devices, topics and sensors below it, and the sensors elsewhere "+
			"that measure it. Use it for questions like 'if the gateway of line 1 fails, which machines are left "+
			"without data?'."),
		mcp.WithString("node", mcp.Required(), mcp.Description(
			"The node: its node uid, the uid of its asset, device, topic or sensor, its path, or a name no other node has; "+
				"'current' for the digital twin's asset")),
	), t.impact)

	if err := server.ServeStdio(s); err != nil {
		log.Fatalf("Server error: %v", err)
	}
}

func (t *tools) graph(ctx context.Context) (*graphtext.Graph, string, error) {
	var out struct {
		Own   string          `json:"digital_twin_asset_uid"`
		Graph graphtext.Graph `json:"graph"`
	}
	if err := t.c.Call(ctx, "asset_graph", nil, &out); err != nil {
		return nil, "", err
	}
	return &out.Graph, out.Own, nil
}

func resolve(g *graphtext.Graph, own, ref string) (*graphtext.Node, error) {
	if strings.EqualFold(strings.TrimSpace(ref), "current") && own != "" {
		ref = own
	}
	return graphtext.Find(g, ref)
}

func (t *tools) overview(ctx context.Context, _ mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	g, own, err := t.graph(ctx)
	if err != nil {
		return mcp.NewToolResultError(err.Error()), nil
	}
	return mcp.NewToolResultText(graphtext.Overview(g, own, overviewMax)), nil
}

func (t *tools) list(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	g, own, err := t.graph(ctx)
	if err != nil {
		return mcp.NewToolResultError(err.Error()), nil
	}
	args := req.GetArguments()
	kind := strings.ToLower(client.String(args, "kind"))
	if kind != "" {
		known := false
		for _, k := range graphtext.Kinds {
			known = known || k == kind
		}
		if !known {
			return mcp.NewToolResultError("kind is one of: " + strings.Join(graphtext.Kinds, ", ")), nil
		}
	}
	var under *graphtext.Node
	if ref := client.String(args, "under"); ref != "" {
		if under, err = resolve(g, own, ref); err != nil {
			return mcp.NewToolResultError(err.Error()), nil
		}
	}
	return mcp.NewToolResultText(graphtext.List(g, kind, under, client.String(args, "query"), listMax)), nil
}

func (t *tools) get(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	g, own, err := t.graph(ctx)
	if err != nil {
		return mcp.NewToolResultError(err.Error()), nil
	}
	n, err := resolve(g, own, client.String(req.GetArguments(), "node"))
	if err != nil {
		return mcp.NewToolResultError(err.Error()), nil
	}
	return mcp.NewToolResultText(graphtext.Describe(g, n, own)), nil
}

func (t *tools) impact(ctx context.Context, req mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	g, own, err := t.graph(ctx)
	if err != nil {
		return mcp.NewToolResultError(err.Error()), nil
	}
	n, err := resolve(g, own, client.String(req.GetArguments(), "node"))
	if err != nil {
		return mcp.NewToolResultError(err.Error()), nil
	}
	return mcp.NewToolResultText(graphtext.Impact(g, n)), nil
}
