package common

import "slices"

// MemberRole is what a platform user is in a group: its role (Admin, Editor,
// Viewer, or "" when it is not a member) and, when it has one of the roles that
// the group makes (docs/pestanas_pipeline.md §9), what this allows.
type MemberRole struct {
	Role  string     `json:"role"`
	Group *GroupRole `json:"groupRole"`
}

type GroupRole struct {
	Name        string          `json:"name"`
	Permissions RolePermissions `json:"permissions"`
}

// RolePermissions: a nil list does not restrict (all the slides; the actions
// of its base role), an empty one allows none. ViewTabs and OperateTabs are the
// level that a role that starts from Editor has in the tabs of each class of the
// pipelines: hidden, see, run or edit (admin_api, digitalTwin/pipelineForRole.ts).
type RolePermissions struct {
	SlideTags  []string `json:"slideTags"`
	Simulators bool     `json:"simulators"`
	Chat       bool     `json:"chat"`
	Actions    []string `json:"actions"`
	FemModels  bool     `json:"femModels"`

	ViewTabs      string `json:"viewTabs"`
	OperateTabs   string `json:"operateTabs"`
	FemModelsEdit bool   `json:"femModelsEdit"`

	// it goes by folders of the asset graph: what it reaches is its Reach
	ByFolders bool `json:"byFolders"`
}

func (r MemberRole) IsEditor() bool { return r.Role == "Editor" || r.Role == "Admin" }

// MayChat says whether it may ask the agent of a digital twin of the group.
func (r MemberRole) MayChat() bool {
	return r.Role != "" && (r.Group == nil || r.Group.Permissions.Chat)
}

// MaySimulate says whether it may move the simulators.
func (r MemberRole) MaySimulate() bool {
	return r.Role != "" && (r.Group == nil || r.Group.Permissions.Simulators)
}

// tabLevel is its level in the tabs of a class: an Editor edits them all.
func (r MemberRole) tabLevel(class string) string {
	if !r.IsEditor() {
		return "hidden"
	}
	if r.Group == nil {
		return "edit"
	}
	if class == PipelineTabView {
		return r.Group.Permissions.ViewTabs
	}
	return r.Group.Permissions.OperateTabs
}

// SeesTabs says whether it knows the tabs of a class of the pipeline (without the keys of their settings).
func (r MemberRole) SeesTabs(class string) bool {
	return slices.Contains([]string{"see", "run", "edit"}, r.tabLevel(class))
}

func (r MemberRole) EditsTabs(class string) bool { return r.tabLevel(class) == "edit" }

// EditsFemModels says whether it changes the FEM models and calculates them.
func (r MemberRole) EditsFemModels() bool {
	return r.IsEditor() && (r.Group == nil || r.Group.Permissions.FemModelsEdit)
}

func (r MemberRole) SeesFemModels() bool { return r.Group == nil || r.Group.Permissions.FemModels }

func (r MemberRole) SeesSlide(tag string) bool {
	return r.Group == nil || r.Group.Permissions.SlideTags == nil || slices.Contains(r.Group.Permissions.SlideTags, tag)
}
