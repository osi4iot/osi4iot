package common

import "context"

type PipelineStatus int

const (
	PipelineStatusUnknown PipelineStatus = iota
	PipelineStatusCreated
	PipelineStatusRunning
	PipelineStatusStopped
	PipelineStatusError
	PipelineStatusDeleted
)

func (s PipelineStatus) String() string {
	switch s {
	case PipelineStatusUnknown:
		return "unknown"
	case PipelineStatusCreated:
		return "created"
	case PipelineStatusRunning:
		return "running"
	case PipelineStatusStopped:
		return "stopped"
	case PipelineStatusError:
		return "error"
	case PipelineStatusDeleted:
		return "deleted"
	default:
		return "unknown"
	}
}

type LeaderElector interface {
	IsLeader() bool
}

type Pipeline interface {
	AddWire(wire *Wire)
	ClearChatMessagesHistory(ctx context.Context, userName string)
	CreateTelegramListenNodes(ctx context.Context, org *Org) error
	DeleteWire(wireUid string) error
	GetAssetId() string
	GetDigitalTwinDescription() string
	GetDigitalTwinId() string
	GetDigitalTwinUid() string
	GetGroupId() string
	GetLeaderElector() LeaderElector
	GetNode(nodeUid string) Node
	GetNodeData(nodeUid string) *NodeData
	// GetNodes returns the pipeline's nodes (a copy of the list)
	GetNodes() []Node
	GetNodeInputWires(nodeUid string) []*Wire
	GetNodeOutputIndex(nodeUid string, outputIndex int) []*Wire
	GetNodeOutputWires(nodeUid string) [][]*Wire
	GetOrgHash() string
	GetOrgId() string
	GetPipelineWires() []*Wire
	GetReplicaIndexLeader(ctx context.Context) int
	GetStatus() PipelineStatus
	HasTelegramListenNodes() bool
	HasTelegramListenNodesData() bool
	PublishChatMessages(ctx context.Context, userName string)
	// PublishChatChart sends a chart of a user's conversation (the history
	// carries only references to them).
	PublishChatChart(ctx context.Context, userName, chartId string)
	PublishPipelineStatus(payload PipelineStatusMessage)
	ResetNode(ctx context.Context, nodeUid string) error
	RestartNode(ctx context.Context, nodeUid string) error
	SetStatus(ctx context.Context, status PipelineStatus)
	Start(ctx context.Context, needReinitialization bool)
	StartStatusPublisher(ctx context.Context)
	Stop(ctx context.Context, action string) error
	StopStatusPublisher()
	// some tabs, while the others go on: made again from the tabs of the pipeline, started and stopped
	UpdateTabs(ctx context.Context, tabs []PipelineTab, changed []string)
	StartTabs(ctx context.Context, tabUids []string, needReinitialization bool)
	StopTabs(ctx context.Context, tabUids []string)
}

type PipelineStatusMessage struct {
	PipelineStatus     string `json:"pipelineStatus"`
	ReplicaIndexLeader int    `json:"replicaIndexLeader,omitempty"`
	// the status of each tab, by its uid (the disabled ones have none)
	Tabs map[string]string `json:"tabs,omitempty"`
}
