package main

import (
	"encoding/base64"
	"fmt"
	"log/slog"

	"github.com/nats-io/jwt/v2"
	"github.com/nats-io/nkeys"
)

type InfraService struct {
	Name        string
	NKeyPublic  string
	Permissions jwt.Permissions
}

func buildInfraServices(config *Config) []InfraService {
	return []InfraService{
		{
			Name:       "vector",
			NKeyPublic: config.VectorNKeyPublic,
			Permissions: jwt.Permissions{
				Pub: jwt.Permission{
					Allow: []string{"system.observability.>"},
				},
				Sub: jwt.Permission{
					Deny: []string{">"},
				},
			},
		},
		{
			Name:       "admin_api",
			NKeyPublic: config.AdminApiNKeyPublic,
			Permissions: jwt.Permissions{
				Pub: jwt.Permission{
					Allow: []string{">"},
				},
				Sub: jwt.Permission{
					Allow: []string{">"},
				},
				Resp: &jwt.ResponsePermission{MaxMsgs: 1},
			},
		},
		{
			Name:       "pipelines",
			NKeyPublic: config.PipelinesNKeyPublic,
			Permissions: jwt.Permissions{
				Pub: jwt.Permission{
					Allow: []string{">"},
				},
				Sub: jwt.Permission{
					Allow: []string{">"},
				},
				Resp: &jwt.ResponsePermission{MaxMsgs: 1},
			},
		},
		{
			// deploy_cli identifies the osi4iot deployment CLI. Unlike
			// admin_api/pipelines, it doesn't need general pub/sub access to
			// application subjects — it only manages JetStream (creating,
			// deleting, snapshotting and restoring streams during a NATS
			// scale-up/down), so its permissions are scoped to the JetStream
			// subject space and its own inbox.
			//
			// Note it must allow the WHOLE "$JS.>" space, not just "$JS.API.>":
			// stream backup/restore use additional subjects outside the API
			// tree. A snapshot pushes data to the client and the client must
			// publish flow-control ACKs to "$JS.SNAPSHOT.ACK.>"; a restore
			// pushes chunks back on a server-assigned "$JS.SNAPSHOT.>" subject.
			// Granting only "$JS.API.>" lets the snapshot/restore request
			// through but then fails with "Permissions Violation for Publish
			// to $JS.SNAPSHOT.ACK..." mid-transfer.
			Name:       "deploy_cli",
			NKeyPublic: config.DeployCliNKeyPublic,
			Permissions: jwt.Permissions{
				// Pub: jwt.Permission{
				// 	Allow: []string{"$JS.>", "_INBOX.>"},
				// },
				// Sub: jwt.Permission{
				// 	Allow: []string{"$JS.>", "_INBOX.>"},
				// },
				Pub: jwt.Permission{
					Allow: []string{">"},
				},
				Sub: jwt.Permission{
					Allow: []string{">"},
				},
				Resp: &jwt.ResponsePermission{MaxMsgs: 1},
			},
		},
		{
			// fem_runner (docs/fem_runner.md) only takes the FEM jobs of its stream, FEM_JOBS, which it creates with
			// the consumer of its pool, and tells their events (femjob.>, kept by admin_api's FEM_JOB_EVENTS); it
			// listens to the cancellations of admin_api; it announces itself in the KV FEM_RUNNERS, which it creates.
			// images/fem_runner/permissions_test.go runs a replica with
			// these permissions: keep them in step.
			Name:        "fem_runner",
			NKeyPublic:  config.FemRunnerNKeyPublic,
			Permissions: FemRunnerPermissions(),
		},
		{
			// system_manager exposes manual backup triggers as a NATS
			// request-reply service under system_manager.backup.patroni.>
			// (see system_manager's internal/natssvc). It never publishes
			// on its own initiative -- Pub is fully denied -- it only
			// replies to requests it receives, which Resp authorizes
			// without needing broad Pub access.
			Name:       "system_manager",
			NKeyPublic: config.SystemManagerNKeyPublic,
			Permissions: jwt.Permissions{
				Pub: jwt.Permission{
					Allow: []string{
						"_INBOX.*.*",
						"$JS.>",
					},
				},
				Sub: jwt.Permission{
					Allow: []string{
						"_INBOX.*.*",
						"$SRV.INFO",
						fmt.Sprintf("$SRV.INFO.%s", "system_manager"),
						fmt.Sprintf("$SRV.INFO.%s.*", "system_manager"),
						"$SRV.PING",
						fmt.Sprintf("$SRV.PING.%s", "system_manager"),
						fmt.Sprintf("$SRV.PING.%s.*", "system_manager"),
						"$SRV.STATS",
						fmt.Sprintf("$SRV.STATS.%s", "system_manager"),
						fmt.Sprintf("$SRV.STATS.%s.*", "system_manager"),
						fmt.Sprintf("%s.>", "system_manager"),
					},
				},
				Resp: &jwt.ResponsePermission{MaxMsgs: 1},
			},
		},
	}
}

// FemRunnerPermissions are those of the replicas of fem_runner.
func FemRunnerPermissions() jwt.Permissions {
	return jwt.Permissions{
		Pub: jwt.Permission{
			Allow: []string{
				"$JS.API.INFO",
				"$JS.API.STREAM.CREATE.FEM_JOBS",
				"$JS.API.STREAM.UPDATE.FEM_JOBS",
				"$JS.API.STREAM.INFO.FEM_JOBS",
				"$JS.API.CONSUMER.CREATE.FEM_JOBS.>",
				"$JS.API.CONSUMER.DURABLE.CREATE.FEM_JOBS.>",
				"$JS.API.CONSUMER.INFO.FEM_JOBS.>",
				"$JS.API.CONSUMER.MSG.NEXT.FEM_JOBS.>",
				"$JS.ACK.FEM_JOBS.>",
				// the KV where the replicas announce themselves (busy or free)
				"$JS.API.STREAM.CREATE.KV_FEM_RUNNERS",
				"$JS.API.STREAM.UPDATE.KV_FEM_RUNNERS",
				"$JS.API.STREAM.INFO.KV_FEM_RUNNERS",
				"$KV.FEM_RUNNERS.>",
				"femjob.>",
			},
		},
		Sub: jwt.Permission{
			Allow: []string{"_INBOX.>", "femrunner.cancel.*"},
		},
	}
}

func findInfraServiceByNKey(
	connOpts jwt.ConnectOptions,
	nonce string,
	infraServices []InfraService,
) *InfraService {
	if connOpts.Nkey == "" {
		return nil
	}

	for i, svc := range infraServices {
		if svc.NKeyPublic != connOpts.Nkey {
			continue
		}

		pubKey, err := nkeys.FromPublicKey(connOpts.Nkey)
		if err != nil {
			slog.Error("findInfraServiceByNKey: invalid public key",
				slog.String("service", svc.Name),
				slog.String("error", err.Error()))
			return nil
		}

		// The NATS server re-encodes the signature as standard base64
		// when embedding it in the auth callout JWT, so try both encodings.
		sig, err := base64.StdEncoding.DecodeString(connOpts.SignedNonce)
		if err != nil {
			sig, err = base64.RawURLEncoding.DecodeString(connOpts.SignedNonce)
			if err != nil {
				slog.Error("findInfraServiceByNKey: bad signed nonce",
					slog.String("service", svc.Name),
					slog.String("error", err.Error()))
				return nil
			}
		}

		if err := pubKey.Verify([]byte(nonce), sig); err != nil {
			slog.Error("findInfraServiceByNKey: signature verification failed",
				slog.String("service", svc.Name),
				slog.String("error", err.Error()))
			return nil
		}

		return &infraServices[i]
	}

	slog.Warn("findInfraServiceByNKey: no matching infra service found",
		slog.String("connNkey", connOpts.Nkey))
	return nil
}
