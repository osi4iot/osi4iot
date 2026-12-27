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

func (m *AuthModel) GetDenyTopicsByGroupId(groupIdArray []int64) ([]*Topic, error) {
	var topics []*Topic
	queryString := `SELECT platform.topic.id, platform.topic.group_id,
	platform.topic.topic_type, platform.topic.topic_uid, platform.topic.nats_access_control
	FROM platform.topic WHERE (platform.topic.group_id = ANY($1::bigint[])) AND
	platform.topic.nats_access_control IN ('None', 'Pub', 'Sub')`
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
