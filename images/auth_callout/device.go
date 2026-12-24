package main

import (
	"context"
	"strings"

	"github.com/nats-io/jwt/v2"
)

// A device of the asset graph (docs/grafo_assets.md §11): it connects as dev_<deviceUid> with its own password, by
// NATS or MQTT, and may only publish to the device topics under it (dev2*) and subscribe to its commands (dtm2dev).
// Nothing else of its group.
type Device struct {
	ID                   int64
	GroupID              int64
	DeviceUID            string
	Name                 string
	SecretHash           string
	SecretSalt           string
	IsDisabled           bool
	GroupUID             string
	MQTTAccessControl    string
	OrgMQTTAccessControl string
}

// DeviceTopic is a topic under a device in the asset graph
type DeviceTopic struct {
	TopicType         string
	TopicUID          string
	MQTTAccessControl string
}

// the topic types a device publishes to, and the one it receives
var devicePubTopicTypes = []string{"dev2pdb", "dev2pdb_wt", "dev2pdb_ma", "dev2dtm", "dev2sim"}

const deviceSubTopicType = "dtm2dev"

const devicePrefix = "dev_"

// IsDeviceLogin says whether a username is a device's (dev_<deviceUid>)
func IsDeviceLogin(userName string) bool {
	return strings.HasPrefix(userName, devicePrefix) && len(userName) > len(devicePrefix)
}

func (m *AuthModel) GetDeviceByUID(deviceUID string) (*Device, error) {
	d := &Device{}
	err := m.db.QueryRow(context.Background(), `SELECT d.id, d.group_id, d.device_uid, d.name,
		COALESCE(d.secret_hash, ''), COALESCE(d.secret_salt, ''), d.is_disabled,
		COALESCE(g.group_uid, ''), COALESCE(g.mqtt_access_control, 'None'), COALESCE(o.mqtt_access_control, 'None')
		FROM grafanadb.device d
		JOIN grafanadb.group g ON g.id = d.group_id
		LEFT JOIN grafanadb.org o ON o.id = g.org_id
		WHERE d.device_uid = $1`, deviceUID).
		Scan(&d.ID, &d.GroupID, &d.DeviceUID, &d.Name, &d.SecretHash, &d.SecretSalt, &d.IsDisabled,
			&d.GroupUID, &d.MQTTAccessControl, &d.OrgMQTTAccessControl)
	if err != nil {
		return nil, err
	}
	return d, nil
}

// GetDeviceTopics gives the topics under a device in the asset graph
func (m *AuthModel) GetDeviceTopics(deviceID int64) ([]DeviceTopic, error) {
	rows, err := m.db.Query(context.Background(), `SELECT COALESCE(tp.topic_type, ''), COALESCE(tp.topic_uid, ''),
		COALESCE(tp.mqtt_access_control, 'Pub & Sub')
		FROM grafanadb.asset_graph_node dn
		JOIN grafanadb.asset_graph_edge e ON e.parent_id = dn.id AND e.relation = 'contains'
		JOIN grafanadb.asset_graph_node tn ON tn.id = e.child_id AND tn.kind = 'topic'
		JOIN grafanadb.topic tp ON tp.id = tn.topic_id
		WHERE dn.device_id = $1`, deviceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var topics []DeviceTopic
	for rows.Next() {
		var t DeviceTopic
		if err := rows.Scan(&t.TopicType, &t.TopicUID, &t.MQTTAccessControl); err != nil {
			return nil, err
		}
		topics = append(topics, t)
	}
	return topics, rows.Err()
}

func allows(control, what string) bool {
	return control == "Pub & Sub" || control == what
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

// DevicePermissions are the subjects of a device: publishing to its dev2* topics and subscribing to its dtm2dev ones,
// as far as the MQTT access control of its organization, group and each topic allow. Nothing else.
func DevicePermissions(d *Device, topics []DeviceTopic) jwt.Permissions {
	pub := []string{}
	sub := []string{}
	groupPub := allows(d.MQTTAccessControl, "Pub") && allows(d.OrgMQTTAccessControl, "Pub")
	groupSub := allows(d.MQTTAccessControl, "Sub") && allows(d.OrgMQTTAccessControl, "Sub")
	for _, t := range topics {
		if t.TopicUID == "" {
			continue
		}
		subject := t.TopicType + ".Group_" + d.GroupUID + ".Topic_" + t.TopicUID
		if groupPub && contains(devicePubTopicTypes, t.TopicType) && allows(t.MQTTAccessControl, "Pub") {
			pub = append(pub, subject)
		}
		if groupSub && t.TopicType == deviceSubTopicType && allows(t.MQTTAccessControl, "Sub") {
			sub = append(sub, subject)
		}
	}
	perms := jwt.Permissions{}
	if len(pub) > 0 {
		perms.Pub.Allow = pub
	} else {
		perms.Pub.Deny = []string{">"}
	}
	if len(sub) > 0 {
		perms.Sub.Allow = sub
	} else {
		perms.Sub.Deny = []string{">"}
	}
	return perms
}

// AuthenticateDevice checks the password of a device: why it may not connect, or "" (and its permissions)
func (m *AuthModel) AuthenticateDevice(userName, password string) (jwt.Permissions, string) {
	d, err := m.GetDeviceByUID(strings.TrimPrefix(userName, devicePrefix))
	if err != nil || d == nil {
		return defaultPermissions, "device not found"
	}
	if d.SecretHash == "" || d.SecretSalt == "" {
		return defaultPermissions, "device without credentials"
	}
	if !VerifyPassword(password, d.SecretHash, d.SecretSalt) {
		return defaultPermissions, "invalid credentials"
	}
	if d.IsDisabled {
		return defaultPermissions, "device disabled"
	}
	topics, err := m.GetDeviceTopics(d.ID)
	if err != nil {
		return defaultPermissions, "error reading the topics of the device"
	}
	return DevicePermissions(d, topics), ""
}
