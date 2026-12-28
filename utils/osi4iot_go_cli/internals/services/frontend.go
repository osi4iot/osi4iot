package services

import (
	"fmt"

	"github.com/docker/docker/api/types/swarm"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/resources"
	pt "github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/utils"
)

func FrontendService(
	pd *pt.PlatformData,
	sd pt.SwarmData,
	svcResources resources.SvcResources,
	nodeRoleNumMap map[string]int,
) pt.Service {
	domainName := pd.PlatformInfo.DomainName

	frontendRule := fmt.Sprintf("Host(`%s`)", domainName)
	annotationsLabels := map[string]string{
		"traefik.enable":                                                   "true",
		"traefik.http.routers.frontend.rule":                               frontendRule,
		"traefik.http.routers.frontend.entrypoints":                        "websecure",
		"traefik.http.routers.frontend.tls":                                "true",
		"traefik.http.routers.frontend.tls.certresolver":                   "",
		"traefik.http.routers.frontend.service":                            "frontend",
		"traefik.http.services.frontend.loadbalancer.server.port":          "80",
		"traefik.http.services.frontend.loadbalancer.healthCheck.path":     "/health",
		"traefik.http.services.frontend.loadbalancer.healthCheck.interval": "5s",
		"traefik.http.services.frontend.loadbalancer.healthCheck.timeout":  "3s",
	}

	configs := []*swarm.ConfigReference{
		{
			File: &swarm.ConfigReferenceFileTarget{
				Name: "/run/configs/frontend.conf",
				UID:  "0",
				GID:  "0",
				Mode: 0444,
			},
			ConfigID:   sd.Configs["frontend"].ID,
			ConfigName: sd.Configs["frontend"].Name,
		},
	}

	constraints := []string{
		"node.role==worker",
		"node.labels.platform_worker==true",
	}

	if nodeRoleNumMap["Platform worker"] == 0 {
		constraints = []string{
			"node.role==manager",
		}
	}

	image := utils.GetServiceImage(pd, "frontend", "ghcr.io/osi4iot/frontend_nats:2.0.61")
	return NewService("frontend", pd, sd).
		WithImage(image).
		WithAnnotationsLabels(annotationsLabels).
		WithConfigs(configs).
		WithBurstableResources(
			svcResources.NanoCPUs,
			svcResources.MemoryBytes,
			svcResources.LimitCPUs(),
			svcResources.MemoryBytes,
		).
		WithPlacement(constraints).
		WithModeReplicated(svcResources.ReplicasPtr).
		WithNetworks([]swarm.NetworkAttachmentConfig{
			{Target: sd.Networks["traefik_public"].Name},
		}).
		Build()
}
