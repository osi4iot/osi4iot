package nodes

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"

	"pipelines/logger"
	"pipelines/utils"
)

// The MCP server of Blender (the official one of Blender Lab, blender-mcp): it runs here, as the other servers, and
// sends the code of the agent to the Blender of the platform's service "blender" (images/blender), which the CLI
// turns on and tells pipelines with BLENDER_MCP_HOST (and BLENDER_MCP_PORT, 9876 by default). The server reaches it
// through the node's proxy (aiAgentBlenderTurns.go), which holds a Blender during each turn only, with the scene of
// the user's conversation. Without the service there is no server. Opt-in: only for the nodes that choose it, as
// fem_solver.
const blenderServer = "blender"

// blenderHostEnv names the host of the Blender service; empty: the platform has none.
const blenderHostEnv = "BLENDER_MCP_HOST"

// blenderMcpServer is the server, and false when the platform has no Blender service or, in local mode, no
// blender-mcp (BLENDER_MCP_DIR: the folder "mcp" of the blender_mcp repository, run with uv).
func blenderMcpServer(local bool, getenv func(string) string) (aiAgentServer, bool) {
	if strings.TrimSpace(getenv(blenderHostEnv)) == "" {
		return aiAgentServer{}, false
	}
	srv := aiAgentServer{command: []string{"/opt/blender-mcp/bin/blender-mcp"}, hide: blenderToolHidden}
	if local {
		dir := strings.TrimSpace(getenv("BLENDER_MCP_DIR"))
		if dir == "" {
			return aiAgentServer{}, false
		}
		srv.command = []string{"uv", "--directory", filepath.Clean(dir), "run", "blender-mcp"}
	}
	return srv, true
}

// blenderMcpServerFromEnv is blenderMcpServer with the environment of the process.
func blenderMcpServerFromEnv(local bool) (aiAgentServer, bool) {
	return blenderMcpServer(local, os.Getenv)
}

// blenderToolHidden: the tools that cannot work with Blender in its own container and without a screen. The _for_cli
// ones start a Blender in this container (there is none); the screenshots and the jumps between tabs need its window;
// the renders write their picture in the Blender container, where the agent cannot see it.
func blenderToolHidden(tool string) bool {
	return strings.HasSuffix(tool, "_for_cli") ||
		strings.HasPrefix(tool, "get_screenshot_") ||
		strings.HasPrefix(tool, "jump_to_") ||
		strings.HasPrefix(tool, "render_")
}

// newBlenderTurns is the node's proxy of blender-mcp: the replicas of the service, and the scenes of the
// conversations of this digital twin in the bucket (utils.BlenderSceneKey).
func (n *AiAgentNode) newBlenderTurns(log *logger.Logger) (*blenderTurns, error) {
	host := strings.TrimSpace(os.Getenv(blenderHostEnv))
	port := strings.TrimSpace(os.Getenv("BLENDER_MCP_PORT"))
	if port == "" {
		port = "9876"
	}
	p := n.Pipeline
	key := func(user string) string {
		return utils.BlenderSceneKey(p.GetOrgId(), p.GetGroupId(), p.GetDigitalTwinId(), user)
	}
	client, bucket := n.Fm.GetS3Client(), n.Fm.GetS3BucketName()
	scenes := blenderScenes{
		load: func(ctx context.Context, user string) ([]byte, error) {
			if client == nil || bucket == "" {
				return nil, nil // without a bucket each turn starts from an empty scene
			}
			data, _, err := utils.GetS3Object(ctx, client, bucket, key(user))
			return data, err
		},
		save: func(ctx context.Context, user string, blend []byte) error {
			if client == nil || bucket == "" {
				return errors.New("no S3 bucket")
			}
			_, err := client.PutObject(ctx, &s3.PutObjectInput{
				Bucket: aws.String(bucket), Key: aws.String(key(user)),
				Body: bytes.NewReader(blend), ContentType: aws.String("application/x-blender"),
			})
			return err
		},
	}
	b, err := newBlenderTurns(blenderReplicas(host, port), scenes, log)
	if b != nil {
		b.beforeEnd = n.blenderBeforeEnd(log)
	}
	return b, err
}
