package main

import (
	"reflect"
	"testing"
)

func TestDevicePermissions(t *testing.T) {
	d := &Device{GroupUID: "g7", NATSAccessControl: "Pub & Sub", OrgNATSAccessControl: "Pub & Sub"}
	topics := []DeviceTopic{
		{TopicType: "dev2pdb_wt", TopicUID: "t1", NATSAccessControl: "Pub & Sub"},
		{TopicType: "dtm2dev", TopicUID: "t2", NATSAccessControl: "Pub & Sub"},
		{TopicType: "dev2pdb", TopicUID: "t3", NATSAccessControl: "Sub"}, // the topic refuses publishing
		{TopicType: "sim2dtm", TopicUID: "t4", NATSAccessControl: "Pub & Sub"},
	}
	p := DevicePermissions(d, topics)
	if !reflect.DeepEqual([]string(p.Pub.Allow), []string{"dev2pdb_wt.Group_g7.Topic_t1"}) {
		t.Errorf("pub %v", p.Pub.Allow)
	}
	if !reflect.DeepEqual([]string(p.Sub.Allow), []string{"dtm2dev.Group_g7.Topic_t2"}) {
		t.Errorf("sub %v", p.Sub.Allow)
	}

	// the group allows only subscribing: nothing to publish
	d.NATSAccessControl = "Sub"
	p = DevicePermissions(d, topics)
	if len(p.Pub.Allow) != 0 || !reflect.DeepEqual([]string(p.Pub.Deny), []string{">"}) || len(p.Sub.Allow) != 1 {
		t.Errorf("group Sub: %+v", p)
	}

	// no topics: nothing at all
	p = DevicePermissions(&Device{GroupUID: "g7", NATSAccessControl: "Pub & Sub", OrgNATSAccessControl: "Pub & Sub"}, nil)
	if !reflect.DeepEqual([]string(p.Pub.Deny), []string{">"}) || !reflect.DeepEqual([]string(p.Sub.Deny), []string{">"}) {
		t.Errorf("no topics: %+v", p)
	}

	if !IsDeviceLogin("dev_abc") || IsDeviceLogin("dev_") || IsDeviceLogin("dev2pdb") {
		t.Error("IsDeviceLogin")
	}
}
