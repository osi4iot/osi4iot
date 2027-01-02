package main

import (
	"context"
	"log/slog"
	"slices"
	"strings"
	"time"

	"github.com/nats-io/jwt/v2"
)

type Group struct {
	ID                            string      `json:"id"`
	OrgID                         string      `json:"org_id"`
	Name                          string      `json:"name"`
	Acronym                       string      `json:"acronym"`
	GroupUID                      string      `json:"group_uid"`
	TelegramInvitationLink        string      `json:"telegram_invitation_link"`
	TelegramChatID                string      `json:"telegram_chatid"`
	EmailNotificationChannelID    string      `json:"email_notification_channel_id"`
	TelegramNotificationChannelID string      `json:"telegram_notification_channel_id"`
	IsOrgDefaultGroup             bool        `json:"is_org_default_group"`
	FloorNumber                   int         `json:"floor_number"`
	FeatureIndex                  int         `json:"feature_index"`
	OuterBounds                   [][]float64 `json:"outer_bounds"`
	NATSAccessControl             string      `json:"nats_access_control"`
	OrgNATSAccessControl          string      `json:"org_nats_access_control"`
	Created                       time.Time   `json:"created"`
	Updated                       time.Time   `json:"updated"`
}

// groupSelectColumns are the columns of a group, in the order of the Scans of this file. Most columns of
// platform.group may be NULL (the Telegram fields and notification channels, the access control,
// the dates...), and pgx cannot scan NULL into a string, a bool or a time.Time: one group with a NULL
// made the whole query fail, and the user got no permissions. COALESCE gives the zero value instead.
const groupSelectColumns = `platform.group.id,
	COALESCE(platform.group.org_id::text, ''), COALESCE(platform.group.name, ''), COALESCE(platform.group.acronym, ''),
	COALESCE(platform.group.group_uid, ''),
	COALESCE(platform.group.telegram_invitation_link, ''), COALESCE(platform.group.telegram_chatid, ''),
	COALESCE(platform.group.email_notification_channel_id::text, ''),
	COALESCE(platform.group.telegram_notification_channel_id::text, ''),
	COALESCE(platform.group.is_org_default_group, false),
	COALESCE(platform.group.floor_number, 0), COALESCE(platform.group.feature_index, 0),
	platform.group.outer_bounds,
	COALESCE(platform.group.nats_access_control, 'None'),
	COALESCE(platform.org.nats_access_control, 'None') AS org_nats_access_control,
	COALESCE(platform.group.created, to_timestamp(0)), COALESCE(platform.group.updated, to_timestamp(0))`

// AssetStateSubjects is where pipelines says that the state of an asset of
// the group changed (the Viewer's "Asset state" panel reads it again at
// once). Every member may subscribe; only pipelines publishes there, so it
// is not one of the topic types (topicTypeArray), which members may also
// publish to.
func AssetStateSubjects(groupUID string) string {
	return "assetstate.Group_" + groupUID + ".*"
}

// FemJobSubjects are the events of the group's FEM jobs (docs/fem_runner.md), femjob.Group_<uid>.Twin_<id>.Job_<id>: the
// replicas of fem_runner tell them, every member may follow them (the frontend shows the progress); only fem_runner
// publishes there.
func FemJobSubjects(groupUID string) string {
	return "femjob.Group_" + groupUID + ".>"
}

// FemJobTwinSubjects are those of a digital twin (folders.go)
func FemJobTwinSubjects(groupUID, digitalTwinID string) string {
	return "femjob.Group_" + groupUID + ".Twin_" + digitalTwinID + ".*"
}

// AssetGraphSubject is where admin_api says that the asset graph of the group changed (docs/grafo_assets.md): the
// graph editor and the Map panel read it again, the Listen nodes of subassets subscribe again. Every member may
// subscribe; only admin_api publishes there.
func AssetGraphSubject(groupUID string) string {
	return "assetgraph.Group_" + groupUID
}

// PipelineLogSubjects are the pipeline logs of the group's digital twins (dtmlog): only its editors and
// administrators read them (README, "Permissions"), so a Viewer gets them in its Sub.Deny (Deny wins over the
// Allow of the group's topics). They tell how the pipelines work inside, the nodes' errors and what the AI
// agents answered to other users.
func PipelineLogSubjects(groupUID string) string {
	return "dtmlog.Group_" + groupUID + ".*"
}

func (g *Group) GroupPermissions(authModel *AuthModel) jwt.Permissions {
	groupHash := "Group_" + g.GroupUID
	defaultSubjectArray := []string{}
	for _, topicType := range topicTypeArray {
		topic := topicType + "." + groupHash + ".*"
		defaultSubjectArray = append(defaultSubjectArray, topic)
	}
	defaultSubjectArray = append(defaultSubjectArray, "test."+groupHash)

	var pubSubjetArray []string = []string{}
	if (g.NATSAccessControl == "Pub & Sub" || g.NATSAccessControl == "Pub") && (g.OrgNATSAccessControl == "Pub & Sub" || g.OrgNATSAccessControl == "Pub") {
		pubSubjetArray = append(pubSubjetArray, defaultSubjectArray...)
	}

	var subSubjectArray []string = []string{}
	if (g.NATSAccessControl == "Pub & Sub" || g.NATSAccessControl == "Sub") && (g.OrgNATSAccessControl == "Pub & Sub" || g.OrgNATSAccessControl == "Sub") {
		subSubjectArray = append(subSubjectArray, defaultSubjectArray...)
		subSubjectArray = append(subSubjectArray, AssetStateSubjects(g.GroupUID), FemJobSubjects(g.GroupUID),
			AssetGraphSubject(g.GroupUID))
	}

	var respPermission *jwt.ResponsePermission = &jwt.ResponsePermission{}
	if g.NATSAccessControl != "None" {
		respPermission = &jwt.ResponsePermission{
			MaxMsgs: 1,
		}
	}

	groupServices, err := authModel.GetServicesByGroupID(g.ID)
	if err != nil {
		slog.Error("Error getting group services", "error", err)
	}

	if len(groupServices) != 0 {
		for _, svc := range groupServices {
			svcHash := "svc_" + svc.SvcHash
			svcPupSubject := svcHash + ".*"
			pubSubjetArray = append(pubSubjetArray, svcPupSubject)
		}
		subSubjectArray = append(subSubjectArray, "_INBOX.>")
	}

	denyPub := []string{}
	denySub := []string{}
	groupTopics, err := authModel.GetDenyTopicsByGroupId([]string{g.ID})
	if err != nil {
		slog.Error("Error getting group topics", "error", err)
	}

	for _, topic := range groupTopics {
		topicString := topic.TopicType + "." + groupHash + "." + "Topic_" + topic.TopicUID
		if topic.NATSAccessControl == "None" || topic.NATSAccessControl == "Sub" {
			denyPub = append(denyPub, topicString)
		}
		if topic.NATSAccessControl == "None" || topic.NATSAccessControl == "Pub" {
			denySub = append(denySub, topicString)
		}
	}

	permissions := jwt.Permissions{
		Pub: jwt.Permission{
			Allow: pubSubjetArray,
			Deny:  denyPub,
		},

		Sub: jwt.Permission{
			Allow: subSubjectArray,
			Deny:  denySub,
		},
		Resp: respPermission,
	}

	return permissions
}

func (m *AuthModel) GetGroupByID(id string) (*Group, error) {
	var group Group
	queryString := `SELECT ` + groupSelectColumns + `
	FROM platform.group
	INNER JOIN platform.org ON platform.group.org_id = platform.org.id
	WHERE platform.group.id = $1`
	err := m.db.QueryRow(context.Background(), queryString, id).
		Scan(&group.ID,
			&group.OrgID,
			&group.Name,
			&group.Acronym,
			&group.GroupUID,
			&group.TelegramInvitationLink,
			&group.TelegramChatID,
			&group.EmailNotificationChannelID,
			&group.TelegramNotificationChannelID,
			&group.IsOrgDefaultGroup,
			&group.FloorNumber,
			&group.FeatureIndex,
			&group.OuterBounds,
			&group.NATSAccessControl,
			&group.OrgNATSAccessControl,
			&group.Created,
			&group.Updated,
		)
	if err != nil {
		return nil, err
	}
	return &group, nil
}

func (m *AuthModel) GetGroupByUID(groupUid string) (*Group, error) {
	var group Group
	queryString := `SELECT ` + groupSelectColumns + `
	FROM platform.group
	INNER JOIN platform.org ON platform.group.org_id = platform.org.id
	WHERE platform.group.group_uid = $1`
	err := m.db.QueryRow(context.Background(), queryString, groupUid).
		Scan(&group.ID,
			&group.OrgID,
			&group.Name,
			&group.Acronym,
			&group.GroupUID,
			&group.TelegramInvitationLink,
			&group.TelegramChatID,
			&group.EmailNotificationChannelID,
			&group.TelegramNotificationChannelID,
			&group.IsOrgDefaultGroup,
			&group.FloorNumber,
			&group.FeatureIndex,
			&group.OuterBounds,
			&group.NATSAccessControl,
			&group.OrgNATSAccessControl,
			&group.Created,
			&group.Updated,
		)
	if err != nil {
		return nil, err
	}
	return &group, nil
}

func (m *AuthModel) GetAllGroups() ([]Group, error) {
	var groups []Group
	queryString := `SELECT ` + groupSelectColumns + `
	FROM platform.group
	INNER JOIN platform.org ON platform.group.org_id = platform.org.id`
	rows, err := m.db.Query(context.Background(), queryString)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var group Group
		err := rows.Scan(&group.ID,
			&group.OrgID,
			&group.Name,
			&group.Acronym,
			&group.GroupUID,
			&group.TelegramInvitationLink,
			&group.TelegramChatID,
			&group.EmailNotificationChannelID,
			&group.TelegramNotificationChannelID,
			&group.IsOrgDefaultGroup,
			&group.FloorNumber,
			&group.FeatureIndex,
			&group.OuterBounds,
			&group.NATSAccessControl,
			&group.OrgNATSAccessControl,
			&group.Created,
			&group.Updated)
		if err != nil {
			return nil, err
		}
		groups = append(groups, group)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return groups, nil
}

func (m *AuthModel) GetGroupsByOrgId(orgId string) ([]Group, error) {
	var groups []Group
	queryString := `SELECT ` + groupSelectColumns + `
	FROM platform.group
	INNER JOIN platform.org ON platform.group.org_id = platform.org.id
	WHERE platform.group.org_id = $1`
	rows, err := m.db.Query(context.Background(), queryString, orgId)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var group Group
		err := rows.Scan(&group.ID,
			&group.OrgID,
			&group.Name,
			&group.Acronym,
			&group.GroupUID,
			&group.TelegramInvitationLink,
			&group.TelegramChatID,
			&group.EmailNotificationChannelID,
			&group.TelegramNotificationChannelID,
			&group.IsOrgDefaultGroup,
			&group.FloorNumber,
			&group.FeatureIndex,
			&group.OuterBounds,
			&group.NATSAccessControl,
			&group.OrgNATSAccessControl,
			&group.Created,
			&group.Updated)
		if err != nil {
			return nil, err
		}
		groups = append(groups, group)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return groups, nil
}

func (m *AuthModel) GetSQLGroupsManagedByUser(user *User) ([]Group, error) {
	return m.getSQLGroupsOfMember(user, []string{"Admin"})
}

// GetSQLGroupsOfMemberWithRole are the groups where the user is a member with
// one of these roles (Viewer, Editor, Admin)
func (m *AuthModel) GetSQLGroupsOfMemberWithRole(user *User, roles []string) ([]Group, error) {
	return m.getSQLGroupsOfMember(user, roles)
}

// GetTopicsWithheldByRole are, for each group where the user has a role that
// the group made (docs/pestanas_pipeline.md §9), the topics that this role
// takes from a Viewer or an Editor: the questions to the agent, the simulators
// and, as the level that it has in the tabs of the pipelines says
// (admin_api, digitalTwin/pipelineForRole.ts), the buttons of the Inject nodes,
// which share a topic (only who runs the Operate tabs), and the logs (only who
// sees all the tabs). A Viewer never has the last two.
// pipelines checks it too (this is of when the user connects), and the actions.
func (m *AuthModel) GetTopicsWithheldByRole(user *User) (map[string][]string, error) {
	rows, err := m.db.Query(context.Background(), `SELECT gm.group_id::text, COALESCE((r.permissions->>'chat')::boolean, false),
		COALESCE((r.permissions->>'simulators')::boolean, false),
		COALESCE(r.permissions->>'operateTabs', '') IN ('run', 'edit'),
		COALESCE(r.permissions->>'viewTabs', '') IN ('see', 'run', 'edit') AND COALESCE(r.permissions->>'operateTabs', '') IN ('see', 'run', 'edit')
	FROM platform.group_member gm INNER JOIN platform.group_role r ON r.id = gm.role_id WHERE gm.user_id = $1`, user.ID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	withheld := map[string][]string{}
	for rows.Next() {
		var group string
		var chat, simulators, inject, logs bool
		if err := rows.Scan(&group, &chat, &simulators, &inject, &logs); err != nil {
			return nil, err
		}
		if !chat {
			withheld[group] = append(withheld[group], "sim2llm")
		}
		if !simulators {
			withheld[group] = append(withheld[group], "sim2dtm")
		}
		if !inject {
			withheld[group] = append(withheld[group], "inject")
		}
		if !logs {
			withheld[group] = append(withheld[group], "dtmlog")
		}
	}
	return withheld, rows.Err()
}

// withoutTopicTypes are the subjects that are not of these topic types
func withoutTopicTypes(subjects, topicTypes []string) []string {
	return slices.DeleteFunc(slices.Clone(subjects), func(subject string) bool {
		return slices.ContainsFunc(topicTypes, func(t string) bool { return strings.HasPrefix(subject, t+".") })
	})
}

func (m *AuthModel) getSQLGroupsOfMember(user *User, roles []string) ([]Group, error) {
	var groups []Group
	queryString := `SELECT ` + groupSelectColumns + `
	FROM platform.group
	INNER JOIN platform.org ON platform.group.org_id = platform.org.id
	INNER JOIN platform.group_member ON platform.group_member.group_id = platform.group.id
	WHERE platform.group_member.user_id = $1 AND platform.group_member.role = ANY($2::text[])`
	rows, err := m.db.Query(context.Background(), queryString, user.ID, roles)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var group Group
		err := rows.Scan(&group.ID,
			&group.OrgID,
			&group.Name,
			&group.Acronym,
			&group.GroupUID,
			&group.TelegramInvitationLink,
			&group.TelegramChatID,
			&group.EmailNotificationChannelID,
			&group.TelegramNotificationChannelID,
			&group.IsOrgDefaultGroup,
			&group.FloorNumber,
			&group.FeatureIndex,
			&group.OuterBounds,
			&group.NATSAccessControl,
			&group.OrgNATSAccessControl,
			&group.Created,
			&group.Updated)
		if err != nil {
			return nil, err
		}
		groups = append(groups, group)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	return groups, nil
}

func (m *AuthModel) GetGroupsManagedByUser(user *User) ([]Group, error) {
	var groups []Group
	var err error
	if user.IsPlatformAdmin {
		groups, err = m.GetAllGroups()
		if err != nil {
			return nil, err
		}
	} else {
		orgs, err := m.GetOrgsManagedByUserId(user.ID)
		if err != nil {
			return nil, err
		}
		for _, org := range orgs {
			orgGroups, err := m.GetGroupsByOrgId(org.ID)
			if err != nil {
				return nil, err
			}
			groups = append(groups, orgGroups...)
		}
		groupsManaged, err := m.GetSQLGroupsManagedByUser(user)
		if err != nil {
			return nil, err
		}
		groups = append(groups, groupsManaged...)
	}

	return uniqueGroups(groups), nil
}

// uniqueGroups drops the repeated groups (a user can administer a group and its organization): the same
// subjects twice only make the user JWT bigger.
func uniqueGroups(groups []Group) []Group {
	seen := make(map[string]bool, len(groups))
	out := groups[:0]
	for _, g := range groups {
		if seen[g.ID] {
			continue
		}
		seen[g.ID] = true
		out = append(out, g)
	}
	return out
}
