package common

import (
	"context"
	"pipelines/logger"
)

type NodeStatus int

const (
	NodeStatusCreated NodeStatus = iota
	NodeStatusUpdated
	NodeStatusRunning
	NodeStatusStopped
	NodeStatusError
)

func (s NodeStatus) String() string {
	switch s {
	case NodeStatusCreated:
		return "created"
	case NodeStatusRunning:
		return "running"
	case NodeStatusStopped:
		return "stopped"
	case NodeStatusUpdated:
		return "updated"
	case NodeStatusError:
		return "error"
	default:
		return "unknown"
	}
}

type Node interface {
	Start(ctx context.Context, log *logger.Logger, needReinitialization bool)
	Stop(log *logger.Logger)
	GetUid() string
	GetOrgId() string
	GetOrgHash() string
	GetGroupId() string
	GetAssetId() string
	GetName() string
	GetType() string
	GetXpos() float64
	GetYpos() float64
	GetNumOutputs() int
	GetSettings() map[string]any
	GetDigitalTwinId() string
	GetDigitalTwinUid() string
	GetStatus() NodeStatus
	GetDebug() string
	GetNodeContext() context.Context
	HandleError(err error)
	HandleDebug(msg Message, outputIndex int)
	HandleInfo(msg string)
	HandleWarn(msg string)
	GetNodeInputWires() []*Wire
	GetNodeOutputWires() [][]*Wire
}
