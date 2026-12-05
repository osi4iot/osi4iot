package nodes

import (
	"reflect"
	"testing"
)

func TestBlenderMcpServer(t *testing.T) {
	env := func(m map[string]string) func(string) string { return func(k string) string { return m[k] } }
	// without the Blender service of the platform: no server
	if _, ok := blenderMcpServer(false, env(nil)); ok {
		t.Error("a server without BLENDER_MCP_HOST")
	}
	srv, ok := blenderMcpServer(false, env(map[string]string{"BLENDER_MCP_HOST": "blender"}))
	if !ok || !reflect.DeepEqual(srv.command, []string{"/opt/blender-mcp/bin/blender-mcp"}) || srv.config().Hide == nil {
		t.Errorf("in the image: %+v", srv)
	}
	// local mode: blender-mcp of the repository, with uv; without it, none
	if _, ok := blenderMcpServer(true, env(map[string]string{"BLENDER_MCP_HOST": "127.0.0.1"})); ok {
		t.Error("local mode without BLENDER_MCP_DIR")
	}
	srv, ok = blenderMcpServer(true, env(map[string]string{"BLENDER_MCP_HOST": "127.0.0.1", "BLENDER_MCP_DIR": "/x/blender_mcp/mcp/"}))
	if !ok || !reflect.DeepEqual(srv.config().Args, []string{"--directory", "/x/blender_mcp/mcp", "run", "blender-mcp"}) || srv.config().Command != "uv" {
		t.Errorf("local: %+v", srv.config())
	}
}

// The tools of blender-mcp (commit dbbf836): those that work with Blender in its container and without a screen
func TestBlenderToolsOffered(t *testing.T) {
	all := []string{"execute_blender_code", "execute_blender_code_for_cli", "get_blendfile_summary_datablocks",
		"get_blendfile_summary_datablocks_for_cli", "get_blendfile_summary_missing_files", "get_blendfile_summary_missing_files_for_cli",
		"get_blendfile_summary_of_linked_libraries", "get_blendfile_summary_of_linked_libraries_for_cli", "get_blendfile_summary_path_info",
		"get_blendfile_summary_path_info_for_cli", "get_blendfile_summary_usage_guess", "get_blendfile_summary_usage_guess_for_cli",
		"get_object_detail_summary", "get_objects_summary", "get_python_api_docs", "get_screenshot_of_area_as_image",
		"get_screenshot_of_window_as_image", "get_screenshot_of_window_as_json", "jump_to_tab_by_name", "jump_to_tab_by_space_type",
		"jump_to_view3d_object_by_name", "jump_to_view3d_object_data_by_name", "render_thumbnail_to_path", "render_viewport_to_path",
		"search_api_docs", "search_manual_docs"}
	var offered []string
	for _, tool := range all {
		if !blenderToolHidden(tool) {
			offered = append(offered, tool)
		}
	}
	want := []string{"execute_blender_code", "get_blendfile_summary_datablocks", "get_blendfile_summary_missing_files",
		"get_blendfile_summary_of_linked_libraries", "get_blendfile_summary_path_info", "get_blendfile_summary_usage_guess",
		"get_object_detail_summary", "get_objects_summary", "get_python_api_docs", "search_api_docs", "search_manual_docs"}
	if !reflect.DeepEqual(offered, want) {
		t.Errorf("offered %v", offered)
	}
}

// Like fem_solver, only for the nodes that choose it: not for a node without the setting (all the servers)
func TestBlenderIsOptIn(t *testing.T) {
	all := &AiAgentNode{}
	chosen := &AiAgentNode{mcpSelected: map[string]bool{blenderServer: true}}
	other := &AiAgentNode{mcpSelected: map[string]bool{"current_date": true}}
	if all.mcpChosen(blenderServer) || !chosen.mcpChosen(blenderServer) || other.mcpChosen(blenderServer) || !all.mcpChosen("current_date") {
		t.Error("blender must be opt-in")
	}
	if selected, unknown := parseAiAgentMcpServers(map[string]interface{}{"mcpServers": []interface{}{"blender"}}); !selected[blenderServer] || len(unknown) != 0 {
		t.Errorf("%v %v", selected, unknown)
	}
}
