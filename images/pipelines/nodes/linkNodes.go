package nodes

import (
	"context"
	"fmt"
	"strings"

	"pipelines/common"
	"pipelines/logger"
)

// The Link nodes join the tabs of a pipeline (docs/pestanas_pipeline.md §5): what arrives at a Link out node goes on from
// the Link in node with the same name, in the same process. The Link in is looked for with each message, not when the
// pipeline is made, so that a tab can be deployed again without the others.
//
// A View tab does not lead to an Operate one: admin_api refuses to save such a link, and it is not followed here.

func linkName(settings map[string]any) (string, error) {
	name, _ := settings["linkName"].(string)
	if name = strings.TrimSpace(name); name == "" {
		return "", fmt.Errorf("the link has no name")
	}
	return name, nil
}

type LinkInNode struct {
	BaseNode
	link string
}

func CreateLinkInNode(node common.NodeData, fm common.Manager, p common.Pipeline) (*LinkInNode, error) {
	link, err := linkName(node.Settings)
	if err != nil {
		return nil, err
	}
	return &LinkInNode{BaseNode: newSignalBase(node, fm, p, "LinkIn"), link: link}, nil
}

func (n *LinkInNode) Start(ctx context.Context, log *logger.Logger, needReinitialization bool) {
	n.startSignalNode(ctx, log, func(common.Message, *logger.Logger) error { return nil })
}

type LinkOutNode struct {
	BaseNode
	link string
	// whether the last message found its Link in: the logs are told once, not with each message
	lost bool
}

func CreateLinkOutNode(node common.NodeData, fm common.Manager, p common.Pipeline) (*LinkOutNode, error) {
	link, err := linkName(node.Settings)
	if err != nil {
		return nil, err
	}
	return &LinkOutNode{BaseNode: newSignalBase(node, fm, p, "LinkOut"), link: link}, nil
}

func (n *LinkOutNode) Start(ctx context.Context, log *logger.Logger, needReinitialization bool) {
	n.startSignalNode(ctx, log, n.processMessage)
}

func (n *LinkOutNode) processMessage(msg common.Message, log *logger.Logger) error {
	end := n.linkIn()
	problem := ""
	switch {
	case end == nil:
		problem = fmt.Sprintf("no Link in node named %q is running: its messages are lost", n.link)
	case n.tabClass(n.NodeUid) == common.PipelineTabView && n.tabClass(end.NodeUid) != common.PipelineTabView:
		problem = fmt.Sprintf("the link %q goes from a View tab to an Operate one: it is not followed", n.link)
	}
	if problem != "" {
		if !n.lost {
			n.HandleWarn(problem)
		}
		n.lost = true
		return nil
	}
	n.lost = false
	end.sendToOutputs(msg, log)
	return nil
}

func (n *LinkOutNode) linkIn() *LinkInNode {
	for _, node := range n.Pipeline.GetNodes() {
		if in, ok := node.(*LinkInNode); ok && in.link == n.link && in.IsRunning() {
			return in
		}
	}
	return nil
}

func (n *LinkOutNode) tabClass(nodeUid string) string {
	if data := n.Pipeline.GetNodeData(nodeUid); data != nil {
		return data.TabClass
	}
	return ""
}
