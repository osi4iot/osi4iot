package nodes

import (
	"os"
	"path/filepath"
	"strings"
)

// The MCP server of Blender (the official one of Blender Lab, blender-mcp): it runs here, as the other servers, and
// sends the code of the agent to the Blender of the platform's service "blender" (images/blender), which the CLI
// turns on and tells pipelines with BLENDER_MCP_HOST (and BLENDER_MCP_PORT, 9876 by default), inherited by the
// server. Without the service there is no server. Opt-in: only for the nodes that choose it, as fem_solver.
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
