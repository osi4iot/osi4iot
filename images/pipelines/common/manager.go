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
)

type Manager interface {
	GetAssets() []*Asset
	GetAssetById(assetId int) *Asset
	// GetOrLoadAsset is GetAssetById, asking admin_api for an asset not
	// known yet (created after the service started).
	GetOrLoadAsset(ctx context.Context, groupId, assetId int) *Asset
	GetAssetByUid(assetUid string) *Asset
	GetAssetsByGroupId(groupId int) []*Asset
	GetAssetByShortUidAndGroupId(shortUid string, groupId int) *Asset
	AddAsset(ctx context.Context, asset *Asset)
	AddAssets(ctx context.Context, assets []*Asset)
	DeleteAsset(assetId int) error

	AddAssetTopicRef(assetId int, topicId int, topicRef string)
	DeleteAssetTopic(assetId int, topicRef string) error
	DeleteAssetTopicRef(assetId int, topicRef string) error
	AddAssetTopicsRef(assetTopics []*AssetTopic)
	GetTopicByAssetId(assetId int, topicRef string) *Topic
	GetTopicsByAssetId(assetId int) map[string]*Topic

	GetAssetS3Folder(assetId int, folderName string) *AssetS3Folder
	GetAssetS3FolderByAssetId(assetId int) []*AssetS3Folder
	UpdateAssetS3FolderStatsById(ctx context.Context, groupId int, assetId int, folderName string, stats S3FolderStats) error

	GetDigitalTwins() []*DigitalTwin
	GetDigitalTwin(digitalTwinId int) *DigitalTwin
	AddDigitalTwin(ctx context.Context, digitalTwin *DigitalTwin, createPipeline bool)
	AddDigitalTwins(ctx context.Context, digitalTwins []*DigitalTwin)
	DeleteDigitalTwin(ctx context.Context, digitalTwinId int) error
	UpdateDigitalTwin(digitalTwin *DigitalTwin) error
	GetDigitalTwinKvStore(digitalTwinId int) *nats_pkg.KVStore
	AddDigitalTwinTopicsRef(digitalTwinTopics []*DigitalTwinTopic)
	AddDigitalTwinTopicRef(digitalTwinId int, topicRef string, topicId int) error
	GetTopicByADigitalTwinId(digitalTwinId int, topicRef string) *Topic
	GetTopicsByDigitalTwinId(digitalTwinId int) map[string]*Topic
	DeleteDigitalTwinTopicsRefByDTid(digitalTwinId int) error
	DeleteDigitalTwinTopicRef(digitalTwinId int, topicRef string) error

	GetMlModels() []*MLModel
	GetMlModel(modelId int) *MLModel
	AddMlModel(model *MLModel)
	AddMlModels(ctx context.Context, models []*MLModel)
	DeleteMlModel(modelId int) error
	UpdateMlModel(model *MLModel) error
	GetS3MlModelFolderInfo(ctx context.Context, groupId int, mlModelId int) []*S3FolderFileInfo
	GetMlModelData(ctx context.Context, orgId int, groupId int, mlModelId int) ([]byte, error)
	GetMlModelFile(ctx context.Context, groupId int, mlModelId int) error

	StartNodes(ctx context.Context)
	StopPipelines(ctx context.Context)

	CreatePipelineInDigitalTwin(ctx context.Context, digitalTwinId int)
	UpdatePipelineInDigitalTwin(ctx context.Context, digitalTwinId int)
	StartNodesInDigitalTwin(ctx context.Context, digitalTwinId int, needReinitialization bool)
	RestartNodesInDigitalTwin(ctx context.Context, digitalTwinId int, needReinitialization bool)
	StopNodesInDigitalTwin(ctx context.Context, digitalTwinId int, action string)
	StopPipelineStatusPublisher(digitalTwinId int)
	DeletePipelineInDigitalTwin(ctx context.Context, digitalTwinId int)

	GetOrgs() []*Org
	GetOrg(orgId int) *Org
	AddOrg(ctx context.Context, org *Org)
	AddOrgs(ctx context.Context, orgs []*Org)
	DeleteOrg(ctx context.Context, orgId int) error
	UpdateOrg(ctx context.Context, org *Org) error

	GetGroups() []*Group
	GetGroup(groupId int) *Group
	AddGroup(ctx context.Context, group *Group)
	AddGroups(ctx context.Context, groups []*Group)
	DeleteGroup(ctx context.Context, groupId int) error
	UpdateGroup(group *Group) error
	GetGroupKvStore(groupId int) *nats_pkg.KVStore

	GetNotificationChannels() []*NotificationChannel
	GetNotificationChannel(channelId int) *NotificationChannel
	AddNotificationChannel(channel *NotificationChannel)
	AddNotificationChannels(channels []*NotificationChannel)
	DeleteNotificationChannel(channelId int) error
	UpdateNotificationChannel(channel *NotificationChannel) error

	DeleteSensor(sensorId int) error

	GetTopics() []*Topic
	GetTopic(topicId int) *Topic
	AddTopic(topic *Topic)
	AddTopics(topics []*Topic)
	DeleteTopic(topicId int) error
	UpdateTopic(topic *Topic) error
	GetTopicByTopicRef(assetId int, digitalTwinId int, topicRef string) *Topic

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
	GetGroupNotificationEmail(groupId int) string
	GetGroupTelegramChatID(groupId int) int64

	GetFunctionsTimeout() int

	GetReplicaIndex() int

	GetEncryptionSecretKey() string
	GetOrgLlmEnabled(orgId int) bool
	GetOrgLlmProviderApiKey(orgId int) string
	GetOrgLlmProviderUrl(orgId int) string
	GetOrgLlmProviderType(orgId int) string
	GetOrgLlmAllowedModels(orgId int) []string
	GetGroupLlmEnabled(groupId int) bool
	GetDefaultLlmModel() string
	GetDefaultLlmTemperature() float32
	GetDefaultLlmTopK() int32
	GetDefaultLlmTopP() float32
	GetLlmMaxTokens() int
	GetMcpServersPath() string
	GetPipelinesDataPath() string
	GetMaxChatMessagesPerUser() int

	GetS3DigitalTwinFolderInfo(ctx context.Context, groupId int, digitalTwinId int, folder string, slideId, fem string) []*S3FolderFileInfo
	GetFemResultsPath(orgId int, groupId int, digitalTwinId int) string
	// FEM results of the 3D model of a slide of the digital twin's Viewer
	// (slideId "": the first slide that has them): those of the FEM objects
	// of its scene and of each of its FEM models
	FemResultsSets(ctx context.Context, orgId, groupId, digitalTwinId int, slideId string) ([]FemResultsSet, error)
	GetDigitalTwinFolder(orgId int, groupId int, digitalTwinId int) string
	AddFemResultsInDigitalTwins(ctx context.Context) error
	// fem: the FEM model of the slide whose results they are ("": the scene's)
	AddFemResultsInDigitalTwin(ctx context.Context, digitalTwinId int, slideId, fem string) error
	// GetSubassets: the subassets of an asset in the asset graph of its group
	// (docs/grafo_assets.md), asked to admin_api each time.
	GetSubassets(ctx context.Context, groupId, assetId int) ([]Subasset, error)
	// AssetGraph: the asset graph of a group, as admin_api gives it (docs/grafo_assets.md)
	AssetGraph(ctx context.Context, groupId int) (*graphtext.Graph, error)
	// SaveSlideFemModel replaces a FEM model and its FEM results in a slide of the
	// digital twin's Viewer (fem.SaveToSlide); false: it already had them.
	SaveSlideFemModel(ctx context.Context, groupId, digitalTwinId int, slideId, fem string, files SlideFemFiles) (bool, error)
	// SaveSlideScene replaces the scene (the 3D model) of a slide with a binary glTF (admin_api slideScene.ts;
	// body {version, glb}); false: it already had it.
	SaveSlideScene(ctx context.Context, groupId, digitalTwinId int, slideId string, body map[string]any) (bool, error)
	// SlideScene is the file of the scene of a slide (a .glb, or a .gltf with its data inside), to open it in
	// Blender; fileName "": the slide has none.
	SlideScene(ctx context.Context, groupId, digitalTwinId int, slideId string) (fileName string, data []byte, err error)
	// RemoveSlideScene leaves a slide without its scene (its FEM models stay); false: it had none.
	RemoveSlideScene(ctx context.Context, groupId, digitalTwinId int, slideId string) (bool, error)
	// RemoveSlideFemModel removes a FEM model and its FEM results from a slide (fem.RemoveFromSlide); false: it had
	// none of that name.
	RemoveSlideFemModel(ctx context.Context, groupId, digitalTwinId int, slideId, fem string) (bool, error)
	// SaveSlideGeoSet saves a geo set in a slide of the digital twin's Viewer (geo.SaveToSlide, the Weather node;
	// admin_api geoSets.ts): dir holds its manifest.json and the folder of its Parquet files; false: it already had it.
	// GetGeoProviderKey is the key of a data provider of the maps (aemet, openmeteo, meteofrance, cds) of an
	// organization, decrypted; "" when it has none.
	GetGeoProviderKey(ctx context.Context, orgId int, provider string) (string, error)
	SaveSlideGeoSet(ctx context.Context, groupId, digitalTwinId int, slideId, name, version, dir string) (bool, error)
	// RemoveSlideGeoSet removes a geo set of a slide (geo.RemoveFromSlide); false: it had none of that name.
	RemoveSlideGeoSet(ctx context.Context, groupId, digitalTwinId int, slideId, name string) (bool, error)
	// FemJobRequest calls admin_api's FEM jobs (docs/fem_runner.md; the FEM Runner nodes): method and path after its
	// base URL, such as "/fem_job/<groupId>". The status and body of the answer, also when admin_api refuses.
	FemJobRequest(ctx context.Context, method, path string, body any) (int, []byte, error)
	// SlideFemModels are the names of the FEM models of a slide (its scope).
	SlideFemModels(ctx context.Context, groupId, digitalTwinId int, slideId string) ([]string, error)
	DeleteFemResultsInDigitalTwin(digitalTwinId int, slideId, fem string) error

	KnowledgeS3Prefix(orgId, groupId int) string
	// KnowledgeAccess is what a digital twin's doc_info server needs to
	// list and search the knowledge base documents the digital twin may
	// read; ok is false when its group's knowledge base is not enabled.
	KnowledgeAccess(groupId, digitalTwinId int) (url string, token string, ok bool)
	// KnowledgeDocumentsVersion changes when the documents a digital twin
	// may read change; "" when it may read none.
	KnowledgeDocumentsVersion(ctx context.Context, groupId, digitalTwinId int) (string, error)
	// AgentDataAccess is what a digital twin's sensor_history and
	// asset_state MCP servers need: pipelines' agent data endpoint and the
	// digital twin's token. ok is false when it is not running.
	AgentDataAccess(groupId, digitalTwinId int) (url string, token string, ok bool)
	// TakeAgentChart is a chart a sensor_history tool drew for the digital
	// twin's agent (by the id the tool returned), given once.
	TakeAgentChart(digitalTwinId int, chartId string) (ChatChart, bool)
	// DrawAgentChart draws a chart for an agent of the digital twin: its id.
	DrawAgentChart(digitalTwinId int, chart XYChart) (string, error)
	// KeepAgentImage keeps a picture (the preview of a Blender scene) to be shown with the agent's answer, as a
	// chart: its id.
	KeepAgentImage(digitalTwinId int, image ChatChart) (string, error)
	// PeekAgentChart is the same chart, left to be taken.
	PeekAgentChart(digitalTwinId int, chartId string) (ChatChart, bool)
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
	GetTelegramApprover(ctx context.Context, groupId int, telegramUserId int64) (string, error)

	// CanOperateGroup says whether a platform user (its login) may act on the
	// alarms and requests of a group from the viewer: an Editor or an Admin
	// of the group (README, "Permissions"). Cached for a minute.
	CanOperateGroup(ctx context.Context, groupId int, login string) (bool, error)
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
