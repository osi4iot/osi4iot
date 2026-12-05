package utils

import "fmt"

// BlenderScenesUserPrefix is the folder of a user's Blender scene in the chat of a digital twin (the .blend that the
// AI agents with the MCP server "blender" work on, one per conversation), with the final slash. The user's folder is
// that of the attachments: no login appears in the bucket. Deleted with the conversation.
func BlenderScenesUserPrefix(orgId, groupId, digitalTwinId int, login string) string {
	return fmt.Sprintf("org_data/org_%d/group_%d/blender/dt_%d/%s/", orgId, groupId, digitalTwinId, ChatAttachmentUserFolder(login))
}

// BlenderSceneKey is the key of that .blend
func BlenderSceneKey(orgId, groupId, digitalTwinId int, login string) string {
	return BlenderScenesUserPrefix(orgId, groupId, digitalTwinId, login) + "scene.blend"
}
