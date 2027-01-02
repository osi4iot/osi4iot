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
// of a Viewer), an empty one allows none.
type RolePermissions struct {
	SlideTags  []string `json:"slideTags"`
	Simulators bool     `json:"simulators"`
	Chat       bool     `json:"chat"`
	Actions    []string `json:"actions"`
	FemModels  bool     `json:"femModels"`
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

func (r MemberRole) SeesFemModels() bool { return r.Group == nil || r.Group.Permissions.FemModels }

func (r MemberRole) SeesSlide(tag string) bool {
	return r.Group == nil || r.Group.Permissions.SlideTags == nil || slices.Contains(r.Group.Permissions.SlideTags, tag)
}
