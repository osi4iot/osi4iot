package main

import (
	"context"
	"fmt"
	"os"
	"slices"
	"sort"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

// The queries on the schema of the platform, when AUTH_TEST_DSN is set: a database to spend, just made by admin_api's
// preparePlatformSchema (images/admin_api/src/initialization/schema).
func testModel(t *testing.T) *AuthModel {
	t.Helper()
	dsn := os.Getenv("AUTH_TEST_DSN")
	if dsn == "" {
		t.Skip("AUTH_TEST_DSN not set")
	}
	pool, err := pgxpool.New(context.Background(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return NewAuthModel(pool)
}

func TestPermissionsByAccount(t *testing.T) {
	m := testModel(t)
	exec := func(sql string, args ...any) int64 {
		t.Helper()
		var id int64
		if err := m.db.QueryRow(context.Background(), sql+" RETURNING 1", args...).Scan(&id); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
		return id
	}
	idOf := func(sql string, args ...any) (id string) {
		t.Helper()
		if err := m.db.QueryRow(context.Background(), sql+" RETURNING id", args...).Scan(&id); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
		return id
	}
	if _, err := m.db.Exec(context.Background(), `TRUNCATE platform.account, platform."user" CASCADE`); err != nil {
		t.Fatal(err)
	}
	user := func(login string, admin, service bool) string {
		return idOf(`INSERT INTO platform."user" (login, email, password_hash, is_platform_admin, is_service_account)
			VALUES ($1, $2, $3, $4, $5)`, login, login+"@example.org", testHash, admin, service)
	}
	// two accounts: A with two organizations of a group each, B with one
	account := func(n string) string {
		return idOf(`INSERT INTO platform.account (account_uid, name, acronym) VALUES ($1, $1, $1)`, n)
	}
	org := func(account string, n string) string {
		return idOf(`INSERT INTO platform.org (account_id, name, acronym, org_hash, nats_access_control) VALUES ($1, $2, $2, $2, 'Pub & Sub')`, account, n)
	}
	group := func(org string, n string) string {
		return idOf(`INSERT INTO platform."group" (org_id, name, acronym, group_uid, nats_access_control) VALUES ($1, $2, $2, $2, 'Pub & Sub')`, org, n)
	}
	a, b := account("A"), account("B")
	a1, a2, b1 := org(a, "A1"), org(a, "A2"), org(b, "B1")
	ga1, _, _ := group(a1, "ga1"), group(a2, "ga2"), group(b1, "gb1")

	exec(`INSERT INTO platform.account_member (account_id, user_id, role) VALUES ($1, $2, 'Admin')`, a, user("account.admin", false, false))
	exec(`INSERT INTO platform.org_member (org_id, user_id, role) VALUES ($1, $2, 'Admin')`, a1, user("org.admin", false, false))
	user("platform.admin", true, false)
	for _, role := range []string{"Viewer", "Editor", "Admin"} {
		id := user("group."+strings.ToLower(role), false, false)
		exec(`INSERT INTO platform.org_member (org_id, user_id, role) VALUES ($1, $2, 'Viewer')`, a1, id)
		exec(`INSERT INTO platform.group_member (group_id, user_id, role) VALUES ($1, $2, $3)`, ga1, id, role)
	}
	user("group_gb1", false, false) // a person who chose the name of a service account
	user("dev2pdb", false, false)
	exec(`INSERT INTO platform.topic (group_id, topic_type, topic_uid, nats_access_control) VALUES ($1, 'dev2pdb', 'shut', 'None')`, ga1)

	publishes := func(login string) string {
		t.Helper()
		u, err := m.GetUserByUsernameOrEmail(login)
		if err != nil {
			t.Fatalf("%s: %v", login, err)
		}
		if !VerifyPassword(testPassword, u.PasswordHash) {
			t.Fatalf("%s: its password was refused", login)
		}
		p := u.GetPermissions(m, nil, nil)
		seen := map[string]bool{}
		for _, s := range p.Pub.Allow {
			if s == ">" {
				seen["all"] = true
			}
			if rest, ok := strings.CutPrefix(s, "dev2pdb.Group_"); ok {
				seen[strings.SplitN(rest, ".", 2)[0]] = true
			}
		}
		var out []string
		for g := range seen {
			out = append(out, g)
		}
		sort.Strings(out)
		return strings.Join(out, " ")
	}
	for login, want := range map[string]string{
		"platform.admin":            "all",
		"account.admin":             "ga1 ga2", // every organization of its account, none of the other
		"account.admin@example.org": "ga1 ga2",
		"org.admin":                 "ga1",
		"group.admin":               "ga1",
		"group.editor":              "ga1",
		"group.viewer":              "",
		"group_gb1":                 "",
		"dev2pdb":                   "",
	} {
		if got := publishes(login); got != want {
			t.Errorf("%s publishes to the measurements of %q, want %q", login, got, want)
		}
	}
	// a viewer subscribes, and a topic closed in the platform is closed to everybody of the group
	u, _ := m.GetUserByUsernameOrEmail("group.viewer")
	p := u.GetPermissions(m, nil, nil)
	if !contains(p.Sub.Allow, "dev2pdb.Group_ga1.*") {
		t.Errorf("the viewer does not see its group: %v", p.Sub.Allow)
	}
	if !contains(p.Sub.Deny, "dev2pdb.Group_ga1.Topic_shut") {
		t.Errorf("the closed topic is not denied: %v", p.Sub.Deny)
	}
	if u, _ := m.GetUserByUsernameOrEmail("dev2pdb"); contains(u.GetPermissions(m, nil, nil).Sub.Allow, "dev2pdb.>") {
		t.Error("a person called dev2pdb reads the measurements of everybody")
	}

	// a role of the group without the chat nor the simulators takes their topics from a Viewer, and nothing else
	chat := func(permissions string) string {
		role := idOf(`INSERT INTO platform.group_role (group_id, name, base, permissions) VALUES ($1, $2, 'Viewer', $3::text::jsonb)`, ga1, fmt.Sprintf("role %d", len(permissions)), permissions)
		exec(`UPDATE platform.group_member SET role_id = $1 WHERE user_id = $2`, role, u.ID)
		p := u.GetPermissions(m, nil, nil)
		var out []string
		for _, topic := range userChatTopicTypes {
			if contains(p.Pub.Allow, "user.group_2eviewer."+topic+".Group_ga1.*") {
				out = append(out, topic)
			}
		}
		if !contains(p.Sub.Allow, "dev2pdb.Group_ga1.*") {
			t.Errorf("with %s it does not see its group: %v", permissions, p.Sub.Allow)
		}
		return strings.Join(out, " ")
	}
	if got := chat(`{"chat":true,"simulators":true}`); got != "sim2llm sim2state approval sim2dtm action" {
		t.Errorf("a role with everything: %s", got)
	}
	if got := chat(`{"chat":false,"simulators":true}`); got != "sim2state approval sim2dtm action" {
		t.Errorf("a role without the chat: %s", got)
	}
	if got := chat(`{"chat":true}`); got != "sim2llm sim2state approval action" {
		t.Errorf("a role without the simulators: %s", got)
	}

	// one that starts from Editor: the logs only who sees all the tabs, the Inject buttons only who runs the Operate ones
	editor, _ := m.GetUserByUsernameOrEmail("group.editor")
	withLevels := func(permissions string) string {
		role := idOf(`INSERT INTO platform.group_role (group_id, name, base, permissions) VALUES ($1, $2, 'Editor', $3::text::jsonb)`, ga1, fmt.Sprintf("editor %d", len(permissions)), permissions)
		exec(`UPDATE platform.group_member SET role_id = $1 WHERE user_id = $2`, role, editor.ID)
		p := editor.GetPermissions(m, nil, nil)
		var out []string
		for _, topic := range []string{"dev2pdb", "sim2llm", "sim2dtm", "inject"} {
			if contains(p.Pub.Allow, topic+".Group_ga1.*") {
				out = append(out, topic)
			}
			if own := contains(p.Pub.Allow, "user.group_2eeditor."+topic+".Group_ga1.*"); own != (strings.HasPrefix(topic, "sim2") && contains(out, topic)) {
				t.Errorf("with %s its copy of %s: %v", permissions, topic, own)
			}
		}
		if !contains(p.Sub.Deny, PipelineLogSubjects("ga1")) {
			out = append(out, "logs")
		}
		return strings.Join(out, " ")
	}
	for permissions, want := range map[string]string{
		`{"chat":true,"simulators":true,"viewTabs":"edit","operateTabs":"edit"}`: "dev2pdb sim2llm sim2dtm inject logs",
		`{"chat":true,"simulators":true,"viewTabs":"edit","operateTabs":"see"}`:  "dev2pdb sim2llm sim2dtm logs",
		`{"chat":false,"viewTabs":"hidden","operateTabs":"run"}`:                 "dev2pdb inject",
		`{}`: "dev2pdb",
	} {
		if got := withLevels(permissions); got != want {
			t.Errorf("an Editor with %s: %q, want %q", permissions, got, want)
		}
	}

	// a role by folders: the topics of its folder one by one, and none of the rest of the group
	folder := func(uid string, parent string) string {
		id := idOf(`INSERT INTO platform.asset_graph_node (group_id, node_uid, kind, name) VALUES ($1, $2, 'folder', $2)`, ga1, uid)
		if parent != "" {
			exec(`INSERT INTO platform.asset_graph_edge (group_id, parent_id, child_id, relation) VALUES ($1, $2, $3, 'contains')`, ga1, parent, id)
		}
		return id
	}
	asset := func(uid string, parent string) string {
		id := idOf(`INSERT INTO platform.asset (group_id, asset_uid, description, type_name) VALUES ($1, $2, $2, 'x')`, ga1, uid)
		node := idOf(`INSERT INTO platform.asset_graph_node (group_id, node_uid, kind, asset_id) VALUES ($1, $2, 'asset', $3)`, ga1, "n_"+uid, id)
		if parent != "" {
			exec(`INSERT INTO platform.asset_graph_edge (group_id, parent_id, child_id, relation) VALUES ($1, $2, $3, 'contains')`, ga1, parent, node)
		}
		topic := idOf(`INSERT INTO platform.topic (group_id, topic_type, topic_uid, nats_access_control) VALUES ($1, 'dev2pdb', $2, 'Pub & Sub')`, ga1, "t_"+uid)
		exec(`INSERT INTO platform.asset_topic (asset_id, topic_id, topic_ref) VALUES ($1, $2, 'dev2pdb_1')`, id, topic)
		return node
	}
	fa, fb := folder("fa", ""), folder("fb", "")
	inner := folder("fa_secret", fa)
	pump := asset("pump", fa)
	asset("pump_valve", pump) // a subasset goes with its root
	asset("vault", inner)
	asset("fan", fb)
	asset("loose", "")
	folderRole := idOf(`INSERT INTO platform.group_role (group_id, name, base, permissions) VALUES ($1, 'by folders', 'Editor',
		'{"chat":true,"simulators":true,"viewTabs":"edit","operateTabs":"edit","byFolders":true,"restOfGroup":"hidden"}')`, ga1)
	for node, level := range map[string]string{fa: "edit", inner: "hidden", fb: "see"} {
		exec(`INSERT INTO platform.group_role_folder (role_id, node_id, level) VALUES ($1, $2, $3)`, folderRole, node, level)
	}
	exec(`UPDATE platform.group_member SET role_id = $1 WHERE user_id = $2`, folderRole, editor.ID)
	reached := func() string {
		p := editor.GetPermissions(m, nil, nil)
		if slices.ContainsFunc(p.Sub.Allow, func(s string) bool { return strings.HasSuffix(s, "Group_ga1.*") || strings.HasSuffix(s, "Group_ga1.>") }) {
			t.Errorf("a role by folders has the whole group: %v", p.Sub.Allow)
		}
		var out []string
		for _, uid := range []string{"pump", "pump_valve", "vault", "fan", "loose"} {
			subject := "dev2pdb.Group_ga1.Topic_t_" + uid
			state := contains(p.Sub.Allow, "assetstate.Group_ga1.Asset_"+uid)
			if state != contains(p.Sub.Allow, subject) {
				t.Errorf("%s: its state %v and its topic not the same", uid, state)
			}
			switch {
			case contains(p.Pub.Allow, subject):
				out = append(out, uid+":edit")
			case state:
				out = append(out, uid+":see")
			}
		}
		return strings.Join(out, " ")
	}
	if got := reached(); got != "pump:edit pump_valve:edit fan:see" {
		t.Errorf("a role by folders reaches %q", got)
	}
	if _, err := m.db.Exec(context.Background(), `UPDATE platform.group_role SET permissions = permissions || '{"restOfGroup":"see"}' WHERE id = $1`, folderRole); err != nil {
		t.Fatal(err)
	}
	if got := reached(); got != "pump:edit pump_valve:edit fan:see loose:see" {
		t.Errorf("with the rest of the group seen it reaches %q", got)
	}

	// a device: its own topic, and nothing else
	device := idOf(`INSERT INTO platform.device (group_id, device_uid, name, secret_hash, secret_salt) VALUES ($1, 'd1', 'd1', 'x', 'y')`, ga1)
	dn := idOf(`INSERT INTO platform.asset_graph_node (group_id, node_uid, kind, device_id) VALUES ($1, 'n1', 'device', $2)`, ga1, device)
	topic := idOf(`INSERT INTO platform.topic (group_id, topic_type, topic_uid, nats_access_control) VALUES ($1, 'dev2pdb', 'own', 'Pub & Sub')`, ga1)
	tn := idOf(`INSERT INTO platform.asset_graph_node (group_id, node_uid, kind, topic_id) VALUES ($1, 'n2', 'topic', $2)`, ga1, topic)
	exec(`INSERT INTO platform.asset_graph_edge (group_id, parent_id, child_id, relation) VALUES ($1, $2, $3, 'contains')`, ga1, dn, tn)
	d, err := m.GetDeviceByUID("d1")
	if err != nil {
		t.Fatal(err)
	}
	topics, err := m.GetDeviceTopics(d.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(DevicePermissions(d, topics).Pub.Allow, " "); got != "dev2pdb.Group_ga1.Topic_own" {
		t.Errorf("the device publishes to %q", got)
	}

	// a service of a group
	exec(`INSERT INTO platform.nats_service (group_id, svc_hash) VALUES ($1, 'h1')`, ga1)
	if svc, err := m.GetServiceByHash("h1"); err != nil || svc.GroupId != ga1 {
		t.Errorf("service: %v %v", svc, err)
	}
	if g, err := m.GetGroupByUID("ga1"); err != nil || g.ID != ga1 {
		t.Errorf("group: %v %v", g, err)
	}
}
