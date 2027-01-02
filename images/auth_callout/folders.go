package main

import (
	"context"
	"slices"
)

// The roles by folders of the asset graph (docs/roles_por_carpetas.md §4): who has one gets the topics of the assets that it
// reaches one by one, instead of those of the whole group. Never a Deny over the whole group: a new topic would be seen
// until somebody denied it. Which assets and topics they are is said by the database (platform.role_assets and
// role_topics), which admin_api asks too.

// folderLevelTopics are the topic types of a level (docs/role_folder_subjects.json): only those that its person uses, so that
// the list is short. own: on its own copy (inbox.go)
type folderLevelTopics struct {
	Sub []string `json:"sub"`
	Pub []string `json:"pub"`
	Own []string `json:"own"`
}

var folderTopics = map[string]folderLevelTopics{
	"see": {
		Sub: []string{"dev2pdb", "dev2pdb_wt", "dev2pdb_ma", "dev2dtm", "dev2sim", "dtm2pdb", "dtm2sim", "sim2dtm", "llm2sim", "state2sim", "action"},
		Pub: []string{},
		Own: []string{"sim2llm", "sim2state", "approval", "sim2dtm", "action"},
	},
	"edit": {
		Sub: []string{"dev2pdb", "dev2pdb_wt", "dev2pdb_ma", "dev2dtm", "dev2sim", "dtm2pdb", "dtm2sim", "sim2dtm", "llm2sim", "state2sim", "action", "dtm2dev", "dtmlog"},
		Pub: []string{"dev2pdb", "dev2pdb_wt", "dev2pdb_ma", "dev2dtm", "dev2sim", "dtm2dev", "sim2dtm", "inject"},
		Own: []string{"sim2llm", "sim2state", "approval", "sim2dtm", "action"},
	},
}

// maxFolderPermissionBytes is what the subjects of the roles by folders of a user may take. NATS refuses the whole
// connection when the answer is over its max_payload (1 MB), and the subjects travel in base64 twice: a JWT inside another one.
// This leaves it in about 800 KB
const maxFolderPermissionBytes = 440 * 1024

type FolderTopic struct {
	UID, Type, Level, Access string
}

// FolderReach is what a role by folders reaches of its group
type FolderReach struct {
	Topics    []FolderTopic
	AssetUIDs []string
	TwinIDs   []string
}

// GetFolderReachOfUser are the groups where the user has a role by folders, with what it reaches of each one
func (m *AuthModel) GetFolderReachOfUser(user *User) (map[string]*FolderReach, error) {
	ctx := context.Background()
	rows, err := m.db.Query(ctx, `SELECT gm.group_id::text, r.id::text FROM platform.group_member gm
		INNER JOIN platform.group_role r ON r.id = gm.role_id
		WHERE gm.user_id = $1 AND r.permissions->>'byFolders' = 'true'`, user.ID)
	if err != nil {
		return nil, err
	}
	roles := map[string]string{}
	for rows.Next() {
		var group, role string
		if err := rows.Scan(&group, &role); err != nil {
			rows.Close()
			return nil, err
		}
		roles[group] = role
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	reaches := map[string]*FolderReach{}
	for group, role := range roles {
		reach := &FolderReach{}
		rows, err := m.db.Query(ctx, `SELECT t.topic_uid, t.topic_type, r.level, COALESCE(t.nats_access_control, 'None')
			FROM platform.role_topics($1) r JOIN platform.topic t ON t.id = r.topic_id ORDER BY t.topic_uid`, role)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var topic FolderTopic
			if err := rows.Scan(&topic.UID, &topic.Type, &topic.Level, &topic.Access); err != nil {
				rows.Close()
				return nil, err
			}
			reach.Topics = append(reach.Topics, topic)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, err
		}
		if err := m.db.QueryRow(ctx, `SELECT COALESCE(array_agg(a.asset_uid ORDER BY a.asset_uid), '{}'),
			COALESCE(array_agg(dt.id::text ORDER BY dt.id) FILTER (WHERE dt.id IS NOT NULL), '{}')
			FROM platform.role_assets($1) r JOIN platform.asset a ON a.id = r.asset_id
			LEFT JOIN platform.digital_twin dt ON dt.asset_id = a.id WHERE r.level <> 'hidden'`, role).
			Scan(&reach.AssetUIDs, &reach.TwinIDs); err != nil {
			return nil, err
		}
		reaches[group] = reach
	}
	return reaches, nil
}

// FolderPermissions are the subjects of a role by folders. withheld: the topic types that the role takes (GetTopicsWithheldByRole)
func (g *Group) FolderPermissions(username string, reach *FolderReach, withheld []string) (pub, sub []string) {
	may := func(access, group, org string) bool {
		both := func(value string) bool { return value == "Pub & Sub" || value == access }
		return both(group) && both(org)
	}
	pubs, subs := may("Pub", g.NATSAccessControl, g.OrgNATSAccessControl), may("Sub", g.NATSAccessControl, g.OrgNATSAccessControl)
	pub, sub = []string{}, []string{}
	for _, topic := range reach.Topics {
		types := folderTopics[topic.Level]
		subject := topic.Type + ".Group_" + g.GroupUID + ".Topic_" + topic.UID
		// (as in the whole group: only what is not published is withheld, but the logs)
		if subs && topic.Access != "None" && topic.Access != "Pub" && slices.Contains(types.Sub, topic.Type) &&
			!(topic.Type == "dtmlog" && slices.Contains(withheld, "dtmlog")) {
			sub = append(sub, subject)
		}
		if !pubs || topic.Access == "None" || topic.Access == "Sub" || slices.Contains(withheld, topic.Type) {
			continue
		}
		if slices.Contains(types.Pub, topic.Type) {
			pub = append(pub, subject)
		}
		if slices.Contains(types.Own, topic.Type) {
			pub = append(pub, UserChatSubjects(username, []string{subject})...)
		}
	}
	if subs {
		for _, uid := range reach.AssetUIDs {
			sub = append(sub, "assetstate.Group_"+g.GroupUID+".Asset_"+uid)
		}
		for _, id := range reach.TwinIDs {
			sub = append(sub, FemJobTwinSubjects(g.GroupUID, id))
		}
		sub = append(sub, AssetGraphSubject(g.GroupUID))
	}
	return pub, sub
}

// bytesOf is what some subjects take in the JSON of the permissions
func bytesOf(subjects ...[]string) int {
	n := 0
	for _, list := range subjects {
		for _, s := range list {
			n += len(s) + 3
		}
	}
	return n
}
