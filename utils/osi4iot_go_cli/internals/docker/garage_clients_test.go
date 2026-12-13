package docker

import (
	"testing"

	"github.com/docker/docker/api/types/swarm"

	pt "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/utils"
)

func TestSetGarageClients(t *testing.T) {
	pi := pt.PlatformInfo{DomainName: "iot.org", S3BucketName: "data", S3BucketType: utils.S3BucketTypeGarage}
	spec := swarm.ServiceSpec{}
	spec.Labels = map[string]string{"app": "osi4iot"}
	spec.TaskTemplate.Networks = []swarm.NetworkAttachmentConfig{{Target: "id_internal"}, {Target: "id_public"}}
	set := func(serve bool) (bool, bool) {
		return setGarageClients(&spec, pi, serve, "id_public", "traefik_public")
	}

	if changed, restarts := set(true); !changed || !restarts {
		t.Error("nothing changed")
	}
	nets := spec.TaskTemplate.Networks
	if len(nets[0].Aliases) != 1 || len(nets[1].Aliases) != 0 || spec.Labels["traefik.enable"] != "true" || spec.Labels["app"] != "osi4iot" {
		t.Errorf("%+v %v", nets, spec.Labels)
	}
	if changed, _ := set(true); changed {
		t.Error("changed again")
	}
	// the route alone does not restart it
	spec.Labels["traefik.enable"] = "false"
	if changed, restarts := set(true); !changed || restarts {
		t.Error(changed, restarts)
	}
	if changed, _ := set(false); !changed || len(nets[0].Aliases) != 0 || len(spec.Labels) != 1 {
		t.Errorf("%+v %v", nets, spec.Labels)
	}

	// deployed by an earlier version, without Traefik's network: no route
	spec.TaskTemplate.Networks = spec.TaskTemplate.Networks[:1]
	if changed, _ := set(true); !changed || len(spec.Labels) != 1 {
		t.Error(spec.Labels)
	}
}
