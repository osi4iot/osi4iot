package docker

import (
	"reflect"
	"testing"

	"github.com/docker/docker/api/types/swarm"
)

func TestUpdatedNetworks(t *testing.T) {
	current := []swarm.NetworkAttachmentConfig{{Target: "id_internal"}, {Target: "id_nats"}, {Target: "id_blender"}}
	got := updatedNetworks(current, nil, []string{"blender_net", "id_blender"})
	if !reflect.DeepEqual(got, current[:2]) {
		t.Errorf("removed: %v", got)
	}
	got = updatedNetworks(current[:2], []string{"id_blender", "id_nats"}, nil)
	if !reflect.DeepEqual(got, current) {
		t.Errorf("added: %v", got)
	}
}
