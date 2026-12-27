package form

import (
	"fmt"
	"strings"

	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/certrenewer"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/data"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/types"
	"github.com/osi4iot/osi4iot/utils/osi4iot/internals/utils"
)

// saveAnswers puts the answers, and what is not asked, in the platform data.
func (w *wizard) saveAnswers() error {
	for _, s := range w.steps() {
		for _, f := range s.fields {
			value := w.get(f.key)
			switch {
			case f.key == retypedPassword, strings.HasPrefix(f.key, "Node_"), f.kind == fileKind:
				continue // below
			}
			data.SetData(f.key, value)
		}
	}
	for key, value := range fixedAnswers {
		data.SetData(key, value)
	}

	pi := &w.pd.PlatformInfo
	if w.get("DEPLOYMENT_LOCATION") != localDeployment {
		previous := pi.NodesData
		pi.NodesData = make([]types.NodeData, w.numNodes())
		for i := range pi.NodesData {
			if i < len(previous) && previous[i].NodeIP == w.get(nodeKey(i+1, "IP")) {
				pi.NodesData[i] = previous[i]
			}
			w.setNode(i+1, &pi.NodesData[i])
		}
	}
	if w.get("DEPLOYMENT_LOCATION") == awsCluster {
		key, err := w.fileContent("AWS_SSH_KEY_PATH")
		if err != nil {
			return fmt.Errorf("SSH key: %w", err)
		}
		pi.AwsSshKeyPath, pi.AwsSshKey = w.answerPath("AWS_SSH_KEY_PATH"), string(key)
	}
	if w.get("DOMAIN_CERTS_TYPE") == caCerts {
		material, err := w.caMaterial()
		if err != nil {
			return fmt.Errorf("domain certificates: %w", err)
		}
		certrenewer.SetCaCerts(w.pd, material, w.answerPath("DOMAIN_SSL_PRIVATE_KEY_PATH"),
			w.answerPath("DOMAIN_SSL_CERT_CRT_PATH"), w.answerPath("DOMAIN_SSL_CA_PEM_PATH"))
	}
	return nil
}

func (w *wizard) setNode(n int, node *types.NodeData) {
	node.NodeLabel = w.get(nodeKey(n, "Label"))
	node.NodeIP = w.get(nodeKey(n, "IP"))
	node.NodeUserName = w.get(nodeKey(n, "UserName"))
	node.NodeRole = w.get(nodeKey(n, "Role"))
	node.NodePassword = w.get(nodeKey(n, "Password"))
}

// generatePlatformSecrets creates every secret the platform generates for
// itself — passwords, keys, NATS credentials and, with Garage, the S3
// keys of every service. It is data.GeneratePlatformSecrets, the one
// place that says what a platform gets; there used to be a copy here,
// and the two had already started to differ.
func generatePlatformSecrets(pd *types.PlatformData) error {
	return data.GeneratePlatformSecrets(pd, false)
}

// createPlatform defines the platform with the answers and writes its state
// file. It runs with the form closed: writing the file may ask for its
// passphrase.
func createPlatform(w *wizard) error {
	if err := w.saveAnswers(); err != nil {
		return err
	}
	platformData := w.pd

	notificationsEmailAddress := w.get("NOTIFICATIONS_EMAIL_ADDRESS")
	data.SetData("NOTIFICATIONS_EMAIL_USER", notificationsEmailAddress)

	platformAdminPassword := w.get("PLATFORM_ADMIN_PASSWORD")
	platformAdminUserName := w.get("PLATFORM_ADMIN_USER_NAME")

	CreateDatabaseData(platformData)

	// Every secret the platform generates for itself, in one place.
	if err := generatePlatformSecrets(platformData); err != nil {
		return fmt.Errorf("generating platform secrets: %w", err)
	}

	nodeRedAdmin := platformAdminUserName
	data.SetData("NODE_RED_ADMIN", nodeRedAdmin)

	nodeRedAdminHash, err := utils.HashPassword(platformAdminPassword)
	if err != nil {
		return fmt.Errorf("hashing NodeRed admin password: %w", err)
	}
	data.SetData("NODE_RED_ADMIN_HASH", nodeRedAdminHash)

	pgAdminDefaultEmail := w.get("PLATFORM_ADMIN_EMAIL")
	data.SetData("PGADMIN_DEFAULT_EMAIL", pgAdminDefaultEmail)

	pgAdminDefaultPassword := platformAdminPassword
	data.SetData("PGADMIN_DEFAULT_PASSWORD", pgAdminDefaultPassword)

	natsBackupS3Prefix := "s3://" + platformData.PlatformInfo.S3BucketName + "/backups/nats_streams"
	data.SetData("NATS_BACKUP_S3_PREFIX", natsBackupS3Prefix)

	// Same bucket, its own prefix — the pattern WALG_S3_PREFIX_* and
	// NATS_BACKUP_S3_PREFIX already follow. Setting it here is what
	// enables the feature at all: system_manager registers no
	// state_file tasks without it, and the CLI never triggers one.
	stateFileS3Prefix := "s3://" + platformData.PlatformInfo.S3BucketName + "/backups/state_file"
	data.SetData("STATE_FILE_S3_PREFIX", stateFileS3Prefix)

	deployLocation := platformData.PlatformInfo.DeploymentLocation
	nodesData := []types.NodeData{}
	numNodes := platformData.PlatformInfo.NumberOfSwarmNodes
	if deployLocation == localDeployment {
		localNodeData, err := utils.GetLocalNodeData()
		if err != nil {
			return fmt.Errorf("getting local node data: %w", err)
		}
		nodesData = append(nodesData, localNodeData)
	} else {
		for idx := 0; idx < numNodes; idx++ {
			nodeData := platformData.PlatformInfo.NodesData[idx]
			nodesData = append(nodesData, nodeData)
		}
	}
	platformData.PlatformInfo.NodesData = nodesData

	data.SetInitialServicesData(platformData)

	err = utils.WritePlatformDataToFile(platformData)
	if err != nil {
		return fmt.Errorf("writing platform data to file: %w", err)
	}

	return nil
}

// CreateDatabaseData sets the database configuration that is not secret:
// role and database names, WAL-G's S3 layout and compression, and the
// initial Patroni node counts. The passwords and keys that go with it are
// generated in generatePlatformSecrets.
func CreateDatabaseData(pd *types.PlatformData) {
	if pd.PlatformInfo.UsePatroniTool {
		// ── Patroni — Admin cluster ─────────────────────────────────────
		data.SetData("POSTGRES_USER", "patroni_admin")

		// ── Patroni — Metrics cluster ───────────────────────────────────
		data.SetData("TIMESCALE_USER", "patroni_metrics")

		// ── WAL-G ───────────────────────────────────────────────────────
		// S3 prefix derived from the bucket name so it's unique per
		// deployment. The admin can override these after creation via the
		// state file if needed.
		data.SetData("WALG_S3_PREFIX_ADMIN", "s3://"+pd.PlatformInfo.S3BucketName+"/backups/patroni_admin")
		data.SetData("WALG_S3_PREFIX_METRICS", "s3://"+pd.PlatformInfo.S3BucketName+"/backups/patroni_metrics")

		// lz4 is the default: fast compression, low CPU, ideal for
		// continuous WAL archiving. The admin can change this before the
		// first backup is taken.
		data.SetData("WALG_COMPRESSION_METHOD", "lz4")

		if pd.PlatformInfo.DeploymentLocation == "Local deployment" {
			data.SetData("NUM_PATRONI_ADMIN_NODES", "1")
			data.SetData("NUM_PATRONI_METRICS_NODES", "1")
		} else {
			if pd.PlatformInfo.NumPatroniAdminNodes == 0 {
				data.SetData("NUM_PATRONI_ADMIN_NODES", "1")
			}
			if pd.PlatformInfo.NumPatroniMetricsNodes == 0 {
				data.SetData("NUM_PATRONI_METRICS_NODES", "1")
			}
		}
	} else {
		data.SetData("POSTGRES_USER", "postgres")
		data.SetData("TIMESCALE_USER", "timescale")
	}

	data.SetData("POSTGRES_DB", "iot_platform_db")
	data.SetData("TIMESCALE_DB", "iot_data_db")
}
