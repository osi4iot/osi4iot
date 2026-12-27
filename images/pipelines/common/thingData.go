package common

import "time"

type ThingData struct {
    // AccountId is the account of the group (every row of iot_data says its account)
    AccountId int
    GroupUID  string
    TopicUID  string
    Topic     string
    Payload   []byte
    Timestamp time.Time
    Deleted   int
}