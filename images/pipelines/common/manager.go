package common

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"pipelines/agentdata/graphtext"
	"pipelines/logger"
	nats_pkg "pipelines/nats"

	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"

	"github.com/osi4iot/fem_go_lib/femmodel"
)

type Manager interface {
	GetAssets() []*Asset
	GetAssetById(assetId string) *Asset
	// GetOrLoadAsset is GetAssetById, asking admin_api for an asset not
	// known yet (created after the service started).
	GetOrLoadAsset(ctx context.Context, groupId, assetId string) *Asset
	GetAssetByUid(assetUid string) *Asset
	GetAssetsByGroupId(groupId string) []*Asset
	GetAssetByShortUidAndGroupId(shortUid string, groupId string) *Asset
	AddAsset(ctx context.Context, asset *Asset)
	AddAssets(ctx context.Context, assets []*Asset)
	DeleteAsset(assetId string) error

	AddAssetTopicRef(assetId string, topicId string, topicRef string)
	DeleteAssetTopic(assetId string, topicRef string) error
	DeleteAssetTopicRef(assetId string, topicRef string) error
	AddAssetTopicsRef(assetTopics []*AssetTopic)
	GetTopicByAssetId(assetId string, topicRef string) *Topic
	GetTopicsByAssetId(assetId string) map[string]*Topic

	GetAssetS3Folder(assetId string, folderName string) *AssetS3Folder
	GetAssetS3FolderByAssetId(assetId string) []*AssetS3Folder
	UpdateAssetS3FolderStatsById(ctx context.Context, groupId string, assetId string, folderName string, stats S3FolderStats) error

	GetDigitalTwins() []*DigitalTwin
	GetDigitalTwin(digitalTwinId string) *DigitalTwin
	AddDigitalTwin(ctx context.Context, digitalTwin *DigitalTwin, createPipeline bool)
	AddDigitalTwins(ctx context.Context, digitalTwins []*DigitalTwin)
	DeleteDigitalTwin(ctx context.Context, digitalTwinId string) error
	UpdateDigitalTwin(digitalTwin *DigitalTwin) error
	GetDigitalTwinKvStore(digitalTwinId string) *nats_pkg.KVStore
	AddDigitalTwinTopicsRef(digitalTwinTopics []*DigitalTwinTopic)
	AddDigitalTwinTopicRef(digitalTwinId string, topicRef string, topicId string) error
	GetTopicByADigitalTwinId(digitalTwinId string, topicRef string) *Topic
	GetTopicsByDigitalTwinId(digitalTwinId string) map[string]*Topic
	DeleteDigitalTwinTopicsRefByDTid(digitalTwinId string) error
	DeleteDigitalTwinTopicRef(digitalTwinId string, topicRef string) error

	GetMlModels() []*MLModel
	GetMlModel(modelId string) *MLModel
	AddMlModel(model *MLModel)
	AddMlModels(ctx context.Context, models []*MLModel)
	DeleteMlModel(modelId string) error
	UpdateMlModel(model *MLModel) error
	GetS3MlModelFolderInfo(ctx context.Context, groupId string, mlModelId string) []*S3FolderFileInfo
	GetMlModelData(ctx context.Context, orgId string, groupId string, mlModelId string) ([]byte, error)
	GetMlModelFile(ctx context.Context, groupId string, mlModelId string) error

	StartNodes(ctx context.Context)
	StopPipelines(ctx context.Context)

	CreatePipelineInDigitalTwin(ctx context.Context, digitalTwinId string)
	UpdatePipelineInDigitalTwin(ctx context.Context, digitalTwinId string)
	StartNodesInDigitalTwin(ctx context.Context, digitalTwinId string, needReinitialization bool)
	RestartNodesInDigitalTwin(ctx context.Context, digitalTwinId string, needReinitialization bool)
	StopNodesInDigitalTwin(ctx context.Context, digitalTwinId string, action string)
	StopPipelineStatusPublisher(digitalTwinId string)
	DeletePipelineInDigitalTwin(ctx context.Context, digitalTwinId string)

	GetOrgs() []*Org
	GetOrg(orgId string) *Org
	AddOrg(ctx context.Context, org *Org)
	AddOrgs(ctx context.Context, orgs []*Org)
	DeleteOrg(ctx context.Context, orgId string) error
	UpdateOrg(ctx context.Context, org *Org) error

	GetGroups() []*Group
	GetGroup(groupId string) *Group
	AddGroup(ctx context.Context, group *Group)
	AddGroups(ctx context.Context, groups []*Group)
	DeleteGroup(ctx context.Context, groupId string) error
	UpdateGroup(group *Group) error
	GetGroupKvStore(groupId string) *nats_pkg.KVStore

	GetNotificationChannels() []*NotificationChannel
	GetNotificationChannel(channelId string) *NotificationChannel
	AddNotificationChannel(channel *NotificationChannel)
	AddNotificationChannels(channels []*NotificationChannel)
	DeleteNotificationChannel(channelId string) error
	UpdateNotificationChannel(channel *NotificationChannel) error

	DeleteSensor(sensorId string) error

	GetTopics() []*Topic
	GetTopic(topicId string) *Topic
	AddTopic(topic *Topic)
	AddTopics(topics []*Topic)
	DeleteTopic(topicId string) error
	UpdateTopic(topic *Topic) error
	GetTopicByTopicRef(assetId string, digitalTwinId string, topicRef string) *Topic

	GetNatsClient() *nats.Conn
	NatsSubscribe(subject string, handler nats.MsgHandler) (*nats.Subscription, error)
	NatsQueueSubscribe(subject, queue string, handler nats.MsgHandler) (*nats.Subscription, error)
	NatsPublish(subject string, msg []byte) error
	NatsPublishWithHeaders(subject string, header nats.Header, data []byte) error

	Log() *logger.Logger

	GetMode() string
	GetPlatformEmailUsername() string
	GetPlatformEmailPassword() string
	GetPlatformTelegramBotToken() string
	GetGroupNotificationEmail(groupId string) string
	GetGroupTelegramChatID(groupId string) int64

	GetFunctionsTimeout() int

	GetReplicaIndex() int

	GetEncryptionSecretKey() string
	GetOrgLlmEnabled(orgId string) bool
	// GetOrgLlmModels are the models that its account grants to an organization (llm.go): PickLlmModel chooses among them.
	GetOrgLlmModels(orgId string) []LlmModel
	GetGroupLlmEnabled(groupId string) bool
	GetDefaultLlmModel() string
	GetDefaultLlmTemperature() float32
	GetDefaultLlmTopK() int32
	GetDefaultLlmTopP() float32
	GetLlmMaxTokens() int
	GetMcpServersPath() string
	GetPipelinesDataPath() string
	GetMaxChatMessagesPerUser() int

	GetS3DigitalTwinFolderInfo(ctx context.Context, groupId string, digitalTwinId string, folder string, slideId, fem string) []*S3FolderFileInfo
	GetFemResultsPath(orgId string, groupId string, digitalTwinId string) string
	// FEM results of the 3D model of a slide of the digital twin's Viewer
	// (slideId "": the first slide that has them): those of the FEM objects
	// of its scene and of each of its FEM models
	FemResultsSets(ctx context.Context, orgId, groupId, digitalTwinId string, slideId string) ([]FemResultsSet, error)
	GetDigitalTwinFolder(orgId string, groupId string, digitalTwinId string) string
	AddFemResultsInDigitalTwins(ctx context.Context) error
	// fem: the FEM model of the slide whose results they are ("": the scene's)
	AddFemResultsInDigitalTwin(ctx context.Context, digitalTwinId string, slideId, fem string) error
	// GetSubassets: the subassets of an asset in the asset graph of its group
	// (docs/grafo_assets.md), asked to admin_api each time.
	GetSubassets(ctx context.Context, groupId, assetId string) ([]Subasset, error)
	// AssetGraph: the asset graph of a group, as admin_api gives it (docs/grafo_assets.md)
	AssetGraph(ctx context.Context, groupId string) (*graphtext.Graph, error)
	// SaveSlideFemModel replaces a FEM model and its FEM results in a slide of the
	// digital twin's Viewer (fem.SaveToSlide); false: it already had them.
	SaveSlideFemModel(ctx context.Context, groupId, digitalTwinId string, slideId, fem string, files SlideFemFiles) (bool, error)
	// SaveSlideScene replaces the scene (the 3D model) of a slide with a binary glTF (admin_api slideScene.ts;
	// body {version, glb}); false: it already had it.
	SaveSlideScene(ctx context.Context, groupId, digitalTwinId string, slideId string, body map[string]any) (bool, error)
	// SlideScene is the file of the scene of a slide (a .glb, or a .gltf with its data inside), to open it in
	// Blender; fileName "": the slide has none.
	SlideScene(ctx context.Context, groupId, digitalTwinId string, slideId string) (fileName string, data []byte, err error)
	// RemoveSlideScene leaves a slide without its scene (its FEM models stay); false: it had none.
	RemoveSlideScene(ctx context.Context, groupId, digitalTwinId string, slideId string) (bool, error)
	// RemoveSlideFemModel removes a FEM model and its FEM results from a slide (fem.RemoveFromSlide); false: it had
	// none of that name.
	RemoveSlideFemModel(ctx context.Context, groupId, digitalTwinId string, slideId, fem string) (bool, error)
	// SaveSlideGeoSet saves a geo set in a slide of the digital twin's Viewer (geo.SaveToSlide, the Weather node;
	// admin_api geoSets.ts): dir holds its manifest.json and the folder of its Parquet files; false: it already had it.
	// GetGeoProviderKey is the key of a data provider of the maps (aemet, openmeteo, meteofrance, cds) that an
	// organization may use, that of its account, decrypted; "" when it has none.
	GetGeoProviderKey(ctx context.Context, orgId string, provider string) (string, error)
	SaveSlideGeoSet(ctx context.Context, groupId, digitalTwinId string, slideId, name, version, dir string) (bool, error)
	// RemoveSlideGeoSet removes a geo set of a slide (geo.RemoveFromSlide); false: it had none of that name.
	RemoveSlideGeoSet(ctx context.Context, groupId, digitalTwinId string, slideId, name string) (bool, error)
	// FemModelData reads the data of a FEM model of the tab FEM Models from the bucket (data.json.gz).
	FemModelData(ctx context.Context, key string) (map[string]any, error)
	// CheckFemModel checks some data over the mesh of a model (mesh.json.gz), and keeps nothing.
	CheckFemModel(ctx context.Context, meshKey string, data map[string]any, origin string) (*femmodel.Result, error)
	// FemJobRequest calls admin_api's FEM jobs (docs/fem_runner.md; the FEM Runner nodes): method and path after its
	// base URL, such as "/fem_job/<groupId>". The status and body of the answer, also when admin_api refuses.
	FemJobRequest(ctx context.Context, method, path string, body any) (int, []byte, error)
	// SlideFemModels are the names of the FEM models of a slide (its scope).
	SlideFemModels(ctx context.Context, groupId, digitalTwinId string, slideId string) ([]string, error)
	DeleteFemResultsInDigitalTwin(digitalTwinId string, slideId, fem string) error

	KnowledgeS3Prefix(orgId, groupId string) string
	// KnowledgeAccess is what a digital twin's doc_info server needs to
	// list and search the knowledge base documents the digital twin may
	// read; ok is false when its group's knowledge base is not enabled.
	KnowledgeAccess(groupId, digitalTwinId string) (url string, token string, ok bool)
	// KnowledgeDocumentsVersion changes when the documents a digital twin
	// may read change; "" when it may read none.
	KnowledgeDocumentsVersion(ctx context.Context, groupId, digitalTwinId string) (string, error)
	// AgentDataAccess is what a digital twin's sensor_history and
	// asset_state MCP servers need: pipelines' agent data endpoint and the
	// token of the agent (nodeUid). reach says, at each call, what of the group
	// the agent reaches then. ok is false when it is not running.
	AgentDataAccess(groupId, digitalTwinId, nodeUid string, reach func(context.Context) (*Reach, error)) (url string, token string, ok bool)
	// TakeAgentChart is a chart a sensor_history tool drew for the digital
	// twin's agent (by the id the tool returned), given once.
	TakeAgentChart(digitalTwinId string, chartId string) (ChatChart, bool)
	// DrawAgentChart draws a chart for an agent of the digital twin: its id.
	DrawAgentChart(digitalTwinId string, chart XYChart) (string, error)
	// KeepAgentImage keeps a picture (the preview of a Blender scene) to be shown with the agent's answer, as a
	// chart: its id.
	KeepAgentImage(digitalTwinId string, image ChatChart) (string, error)
	// PeekAgentChart is the same chart, left to be taken.
	PeekAgentChart(digitalTwinId string, chartId string) (ChatChart, bool)
	// GetFunctionHttpClient is the HTTP client of the Function nodes'
	// scripts: no internal addresses (package safehttp).
	GetFunctionHttpClient() *http.Client

	GetLeaderKvStore() jetstream.KeyValue
	SetPipelineStatusSubscription(ctx context.Context, digitalTwin *DigitalTwin) *SubscriptionGroup

	GetDbPool() *pgxpool.Pool
	GetDbReadPool() *pgxpool.Pool
	GetDuckdbPool() *sql.DB
	GetS3Client() *s3.Client
	GetS3BucketName() string

	SendToIotDataChannel(data ThingData)

	// GetTelegramApprover is the login of the platform user linked to the
	// Telegram account (user id) when it administers the group: group,
	// organization or platform administrator. "" otherwise (Approval nodes).
	GetTelegramApprover(ctx context.Context, groupId, digitalTwinId string, telegramUserId int64) (string, error)

	// CanOperateGroup says whether a platform user (its login) may act on the
	// alarms and requests of a digital twin from the viewer: an Editor or an Admin
	// of its group there (README, "Permissions"). Cached for a minute.
	CanOperateGroup(ctx context.Context, groupId, digitalTwinId, login string) (bool, error)
	// GetGroupRole is the role of a platform user in a digital twin of a group
	// (a role by folders has one in each), and what the role of the group that
	// it has allows. Cached for a minute.
	GetGroupRole(ctx context.Context, groupId, digitalTwinId, login string) (MemberRole, error)
	// PersonReach is what a platform user reaches in a group: nil all of it,
	// which is so unless its role goes by folders of the asset graph.
	PersonReach(ctx context.Context, groupId, login string) (*Reach, error)
	// LimitedReach is what a limited tab of a digital twin reaches: its asset
	// and what it contains.
	LimitedReach(ctx context.Context, groupId, assetId, digitalTwinId string) (*Reach, error)
}

func SchemasAreEqual(a, b map[string]any) bool {
	if len(a) != len(b) {
		return false
	}
	aBytes, err := json.Marshal(a)
	if err != nil {
		return false
	}
	bBytes, err := json.Marshal(b)
	if err != nil {
		return false
	}
	return string(aBytes) == string(bBytes)
}
