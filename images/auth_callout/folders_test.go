package main

import (
	"encoding/json"
	"fmt"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/nats-io/jwt/v2"
	"github.com/nats-io/nkeys"
)

func TestFolderTopicsAreThoseOfTheDocument(t *testing.T) {
	raw, err := os.ReadFile("../../docs/role_folder_subjects.json")
	if err != nil {
		t.Skip("without the repository")
	}
	var doc struct {
		See  folderLevelTopics `json:"see"`
		Edit folderLevelTopics `json:"edit"`
	}
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	if want := map[string]folderLevelTopics{"see": doc.See, "edit": doc.Edit}; !reflect.DeepEqual(folderTopics, want) {
		t.Errorf("folderTopics %+v, and the document says %+v", folderTopics, want)
	}
	for level, types := range folderTopics {
		for _, one := range types.Own {
			if !slices.Contains(userChatTopicTypes, one) {
				t.Errorf("%s: %s has no copy of each user", level, one)
			}
		}
	}
}

func TestFolderPermissions(t *testing.T) {
	g := Group{GroupUID: "g1", NATSAccessControl: "Pub & Sub", OrgNATSAccessControl: "Pub & Sub"}
	reach := &FolderReach{AssetUIDs: []string{"a1"}, TwinIDs: []string{"7"}, Topics: []FolderTopic{
		{"s1", "dev2pdb", "see", "Pub & Sub"}, {"s2", "inject", "see", "Pub & Sub"}, {"s3", "sim2llm", "see", "Pub & Sub"}, {"s4", "dtmlog", "see", "Pub & Sub"},
		// how the actions go is told on the topic itself, and the viewer listens to it
		{"s5", "action", "see", "Pub & Sub"},
		{"e1", "dev2pdb", "edit", "Pub & Sub"}, {"e2", "inject", "edit", "Pub & Sub"}, {"e3", "dtmlog", "edit", "Pub & Sub"},
		{"e4", "dev2pdb", "edit", "None"}, {"e5", "dev2pdb", "edit", "Sub"},
	}}
	pub, sub := g.FolderPermissions("ann", reach, nil)
	wantPub := []string{"user.ann.sim2llm.Group_g1.Topic_s3", "user.ann.action.Group_g1.Topic_s5", "dev2pdb.Group_g1.Topic_e1", "inject.Group_g1.Topic_e2"}
	wantSub := []string{"dev2pdb.Group_g1.Topic_s1", "action.Group_g1.Topic_s5", "dev2pdb.Group_g1.Topic_e1", "dtmlog.Group_g1.Topic_e3", "dev2pdb.Group_g1.Topic_e5",
		"assetstate.Group_g1.Asset_a1", "femjob.Group_g1.Twin_7.*", "assetgraph.Group_g1"}
	if !slices.Equal(pub, wantPub) || !slices.Equal(sub, wantSub) {
		t.Errorf("pub %v\nsub %v", pub, sub)
	}
	if pub, sub := g.FolderPermissions("ann", reach, []string{"sim2llm", "inject", "dtmlog", "action"}); len(pub) != 1 || slices.Contains(sub, "dtmlog.Group_g1.Topic_e3") {
		t.Errorf("what the role takes: %v %v", pub, sub)
	}
	g.OrgNATSAccessControl = "Sub"
	if pub, _ := g.FolderPermissions("ann", reach, nil); len(pub) != 0 {
		t.Errorf("an organization that only subscribes: %v", pub)
	}
}

// The longest list that is let through makes an answer under the max_payload of NATS (1 MB)
func TestMaxFolderPermissionsFitInAMessage(t *testing.T) {
	var list []string
	for i := 0; bytesOf(list) < maxFolderPermissionBytes; i++ {
		list = append(list, fmt.Sprintf("dev2pdb.Group_0192f0c1-2d3e-7f45-8a6b-c7d8e9f0a1b2.Topic_%022d", i))
	}
	issuer, _ := nkeys.CreateAccount()
	user, _ := nkeys.CreateUser()
	userKey, _ := user.PublicKey()
	uc := jwt.NewUserClaims(userKey)
	uc.Permissions.Sub.Allow = list
	inner, err := uc.Encode(issuer)
	if err != nil {
		t.Fatal(err)
	}
	rc := jwt.NewAuthorizationResponseClaims(userKey)
	rc.Audience = strings.Repeat("N", 56)
	rc.Jwt = inner
	token, err := rc.Encode(issuer)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("%d subjects, %d KB of subjects, %d KB of answer", len(list), bytesOf(list)/1024, len(token)/1024)
	if len(token) > 850*1024 {
		t.Errorf("%d bytes", len(token))
	}
}
