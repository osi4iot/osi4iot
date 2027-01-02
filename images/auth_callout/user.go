package main

import (
	"context"
	"encoding/base64"
	"log/slog"
	"slices"
	"time"

	"github.com/nats-io/jwt/v2"
	"github.com/nats-io/nkeys"
)

type User struct {
	ID              string `json:"id"`
	Username        string `json:"login"`
	FirstName       string `json:"first_name"`
	LastName        string `json:"surname"`
	Email           string `json:"email"`
	PasswordHash    string `json:"-"`
	NatsNKey        string `json:"nats_nkey"`
	IsPlatformAdmin bool   `json:"is_platform_admin"`
	IsDisabled      bool   `json:"is_disabled"`
	// IsServiceAccount: a user of the platform itself (dev2pdb, group_…, svc_…): only these have the permissions of their
	// name, which anybody could take for a login
	IsServiceAccount bool      `json:"is_service_account"`
	CreatedAt        time.Time `json:"created"`
	UpdatedAt        time.Time `json:"updated"`
}

// userSelectColumns are the columns of a user, in the order of the Scans of this file; NULL (a user without
// first name, NKey...) becomes the zero value, which pgx can scan (see groupSelectColumns).
const userSelectColumns = `platform."user".id, COALESCE(platform."user".login, ''),
	COALESCE(platform."user".first_name, ''), COALESCE(platform."user".surname, ''),
	COALESCE(platform."user".password_hash, ''),
	COALESCE(platform."user".nats_nkey, ''), COALESCE(platform."user".is_platform_admin, false),
	COALESCE(platform."user".is_disabled, false), COALESCE(platform."user".is_service_account, false),
	COALESCE(platform."user".created, to_timestamp(0)), COALESCE(platform."user".updated, to_timestamp(0))`

func (u *User) GetPermissions(authModel *AuthModel, group *Group, svc *Service) jwt.Permissions {
	if u.IsPlatformAdmin {
		return jwt.Permissions{
			Pub: jwt.Permission{
				Allow: []string{">"},
			},
			Sub: jwt.Permission{
				Allow: []string{">"},
			},
			Resp: &jwt.ResponsePermission{
				MaxMsgs: 1,
			},
		}
	} else if u.IsServiceAccount && u.Username == "dev2pdb" {
		subjectArrray := []string{}
		dev2pdbTopicTypeArray := []string{"dev2pdb", "dev2pdb_ma", "dev2pdb_wt", "dtm2pdb"}
		for _, topicType := range dev2pdbTopicTypeArray {
			topic := topicType + ".>"
			subjectArrray = append(subjectArrray, topic)
		}
		return jwt.Permissions{
			Pub: jwt.Permission{
				Deny: []string{">"},
			},
			Sub: jwt.Permission{
				Allow: subjectArrray,
			},
			Resp: &jwt.ResponsePermission{
				MaxMsgs: 1,
			},
		}
	} else if u.IsServiceAccount && len(u.Username) >= 6 && u.Username[:6] == "group_" {
		// the group is resolved only for the password and NKey logins: a "group_" login that arrives another way
		// (e.g. a JWT of the web) gets nothing, instead of a nil pointer that would stop the service
		if group == nil {
			slog.Error("Group login without its group: no permissions", "username", u.Username)
			return defaultPermissions
		}
		return group.GroupPermissions(authModel)
	} else if u.IsServiceAccount && len(u.Username) >= 4 && u.Username[:4] == "svc_" {
		if svc == nil {
			slog.Error("Service login without its service: no permissions", "username", u.Username)
			return defaultPermissions
		}
		return svc.ServicePermissions(authModel)
	} else {
		groupsManaged, err := authModel.GetGroupsManagedByUser(u)
		if err != nil {
			// fail closed: no permissions; the log says for whom
			slog.Error("Error getting groups managed by user: no permissions", "username", u.Username, "error", err)
			return defaultPermissions
		}

		pubSubjetArray := []string{}
		subSubjectArray := []string{}
		denyPub := []string{}
		denySub := []string{}
		respPermission := &jwt.ResponsePermission{
			MaxMsgs: 1,
		}

		// The roles in a group (README, "Permissions"): an Admin (group,
		// organization or platform administrator) and an Editor get the whole
		// permissions of the group; a Viewer subscribes to its topics (but the
		// pipeline logs, dtmlog) and only publishes to its own copies of the chat
		// topics (questions to the agent, the chat's history, the list of the
		// alarms and requests: pipelines refuses a Viewer's decisions on them).
		editors, err := authModel.GetSQLGroupsOfMemberWithRole(u, []string{"Editor"})
		if err != nil {
			slog.Error("Error getting the groups the user edits: no permissions", "username", u.Username, "error", err)
			return defaultPermissions
		}
		viewers, err := authModel.GetSQLGroupsOfMemberWithRole(u, []string{"Viewer"})
		if err != nil {
			slog.Error("Error getting the groups the user views: no permissions", "username", u.Username, "error", err)
			return defaultPermissions
		}
		withheld, err := authModel.GetTopicsWithheldByRole(u)
		if err != nil {
			slog.Error("Error getting the roles of the user in its groups: no permissions", "username", u.Username, "error", err)
			return defaultPermissions
		}
		byFolders, err := authModel.GetFolderReachOfUser(u)
		if err != nil {
			slog.Error("Error getting the folders that the user reaches in its groups: no permissions", "username", u.Username, "error", err)
			return defaultPermissions
		}
		// (the role of an administrator does not limit it)
		for _, g := range groupsManaged {
			delete(withheld, g.ID)
			delete(byFolders, g.ID)
		}
		// those of a role by folders go one by one, and apart: a group that does not fit is left out whole, because NATS would
		// refuse the connection, and with it all the other groups (admin_api tells it when the role is saved)
		limited := slices.DeleteFunc(uniqueGroups(append(append([]Group{}, editors...), viewers...)), func(g Group) bool { return byFolders[g.ID] == nil })
		isLimited := func(g Group) bool { return byFolders[g.ID] != nil }
		editors, viewers = slices.DeleteFunc(editors, isLimited), slices.DeleteFunc(viewers, isLimited)
		full := uniqueGroups(append(append([]Group{}, groupsManaged...), editors...))
		fullIDs := make(map[string]bool, len(full))
		for _, g := range full {
			fullIDs[g.ID] = true
			groupPermissions := g.GroupPermissions(authModel)
			pubSubjetArray = append(pubSubjetArray, withoutTopicTypes(groupPermissions.Pub.Allow, withheld[g.ID])...)
			subSubjectArray = append(subSubjectArray, groupPermissions.Sub.Allow...)
			if slices.Contains(withheld[g.ID], "dtmlog") {
				denySub = append(denySub, PipelineLogSubjects(g.GroupUID))
			}
			denyPub = append(denyPub, groupPermissions.Pub.Deny...)
			denySub = append(denySub, groupPermissions.Sub.Deny...)
		}

		// its own copies of the chat topics of its groups (inbox.go), with
		// the same restrictions as the topics
		pubSubjetArray = append(pubSubjetArray, UserChatSubjects(u.Username, pubSubjetArray)...)
		denyPub = append(denyPub, UserChatSubjects(u.Username, denyPub)...)

		for _, g := range uniqueGroups(viewers) {
			if fullIDs[g.ID] {
				continue
			}
			groupPermissions := g.GroupPermissions(authModel)
			subSubjectArray = append(subSubjectArray, groupPermissions.Sub.Allow...)
			denySub = append(denySub, groupPermissions.Sub.Deny...)
			// not the pipeline logs (only for editors and administrators)
			denySub = append(denySub, PipelineLogSubjects(g.GroupUID))
			pubSubjetArray = append(pubSubjetArray, UserChatSubjects(u.Username, withoutTopicTypes(groupPermissions.Pub.Allow, withheld[g.ID]))...)
			denyPub = append(denyPub, UserChatSubjects(u.Username, groupPermissions.Pub.Deny)...)
		}

		left := maxFolderPermissionBytes
		for _, g := range limited {
			pub, sub := g.FolderPermissions(u.Username, byFolders[g.ID], withheld[g.ID])
			size := bytesOf(pub, sub)
			if size > left {
				slog.Error("The topics of the folders that the user reaches in the group do not fit in its permissions: it gets none of this group",
					"username", u.Username, "group", g.Acronym, "topics", len(pub)+len(sub), "bytes", size, "left", left)
				continue
			}
			left -= size
			pubSubjetArray = append(pubSubjetArray, pub...)
			subSubjectArray = append(subSubjectArray, sub...)
		}

		if len(pubSubjetArray) == 0 {
			denyPub = append(denyPub, ">")
		}

		// Buzón propio para las respuestas de sus peticiones (request/reply): el frontend se conecta con
		// inboxPrefix = UserInboxPrefix(usuario). Solo el suyo: con "_INBOX.>" podría leer respuestas ajenas.
		// (con ella Allow nunca queda vacío: lo que no esté en Allow sigue denegado)
		subSubjectArray = append(subSubjectArray, UserInboxPrefix(u.Username)+".>")

		return jwt.Permissions{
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
	}

}

func (u *User) GiveUserName() string {
	return u.Username
}

type SimulatedAuthorizationRequest struct {
	UserNkey  string
	Signature string
	Nonce     string
}

func (m *AuthModel) GetUserByUsernameOrEmail(username string) (*User, error) {
	var user User
	query := `SELECT ` + userSelectColumns + `
	FROM platform."user" WHERE lower(platform."user".login) = lower($1) OR lower(platform."user".email) = lower($1)`
	err := m.db.QueryRow(context.Background(), query, username).
		Scan(&user.ID,
			&user.Username,
			&user.FirstName, &user.LastName,
			&user.PasswordHash,
			&user.NatsNKey, &user.IsPlatformAdmin,
			&user.IsDisabled, &user.IsServiceAccount, &user.CreatedAt,
			&user.UpdatedAt,
		)
	if err != nil {
		return nil, err
	}
	return &user, nil
}

func (m *AuthModel) GetUserByNatsNKey(natsNKey string) (*User, error) {
	var user User
	query := `SELECT ` + userSelectColumns + `
	FROM platform."user" WHERE platform."user".nats_nkey = $1`
	err := m.db.QueryRow(context.Background(), query, natsNKey).
		Scan(&user.ID,
			&user.Username,
			&user.FirstName,
			&user.LastName,
			&user.PasswordHash,
			&user.NatsNKey,
			&user.IsPlatformAdmin,
			&user.IsDisabled,
			&user.IsServiceAccount,
			&user.CreatedAt,
			&user.UpdatedAt,
		)
	if err != nil {
		return nil, err
	}
	return &user, nil
}

// verifyNKeyAuth verifies that the signature sent by the client is valid
// using their public NKey and the nonce that was previously sent to them.
func (m *AuthModel) VerifyNKeyAuth(connOpts jwt.ConnectOptions, sendedNonce string) (bool, error) {
	// Convert the public NKey to the nkeys structure.
	pubKey, err := nkeys.FromPublicKey(connOpts.Nkey)
	if err != nil {
		return false, err
	}
	// Decode the signature from base64.
	sig, err := base64.RawURLEncoding.DecodeString(connOpts.SignedNonce)
	if err != nil {
		return false, err
	}
	nonce := []byte(sendedNonce)
	// Verify the signature over the nonce.
	err = pubKey.Verify(nonce, sig)
	if err != nil {
		return false, err
	}

	return true, nil
}
