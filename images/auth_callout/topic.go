package main

import (
	"context"
)

// Only the columns needed for the permissions: the other topic columns
// (payload_json_schema, the dropped S3 ones...) may change without touching
// this service.
type Topic struct {
	ID                int64  `json:"id"`
	GroupID           int64  `json:"group_id"`
	TopicType         string `json:"topic_type"`
	TopicUID          string `json:"topic_uid"`
	NATSAccessControl string `json:"nats_access_control"`
}

// accessControlOf is the access control of a row of org, group or topic: its column nats_access_control, called
// mqtt_access_control until admin_api renames it. By either name, so that this service gives the permissions before and
// after admin_api is updated.
func accessControlOf(row string) string {
	return `COALESCE(to_jsonb(` + row + `)->>'nats_access_control', to_jsonb(` + row + `)->>'mqtt_access_control')`
}

func (m *AuthModel) GetDenyTopicsByGroupId(groupIdArray []int64) ([]*Topic, error) {
	var topics []*Topic
	access := accessControlOf("grafanadb.topic.*")
	queryString := `SELECT grafanadb.topic.id, grafanadb.topic.group_id,
	grafanadb.topic.topic_type, grafanadb.topic.topic_uid, ` + access + `
	FROM grafanadb.topic WHERE (grafanadb.topic.group_id = ANY($1::bigint[])) AND
	` + access + ` IN ('None', 'Pub', 'Sub')`
	rows, err := m.db.Query(context.Background(), queryString, groupIdArray)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var topic Topic
		if err := rows.Scan(&topic.ID, &topic.GroupID, &topic.TopicType,
			&topic.TopicUID,
			&topic.NATSAccessControl); err != nil {
			return nil, err
		}
		topics = append(topics, &topic)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return topics, nil
}
