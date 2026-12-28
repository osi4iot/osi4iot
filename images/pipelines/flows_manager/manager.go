package flows_manager

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"pipelines/admin"
	"pipelines/agentdata"
	"pipelines/common"
	"pipelines/config"
	"pipelines/iotdb"
	"pipelines/logger"
	"pipelines/pipelinelog"
	"pipelines/rag"
	"strconv"
	"strings"
	"sync"
	"time"

	nats_pkg "pipelines/nats"

	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nats-io/nats.go"
	"github.com/nats-io/nats.go/jetstream"
)

type FlowsManager struct {
	Orgs                     *common.ShardedSyncMap
	Groups                   *common.ShardedSyncMap
	Assets                   *common.ShardedSyncMap
	NotificationChannels     *common.ShardedSyncMap
	Topics                   *common.ShardedSyncMap
	AssetTopicsRef           *common.ShardedSyncMap
	DigitalTwinTopicsRef     *common.ShardedSyncMap
	MLModels                 *common.ShardedSyncMap
	DigitalTwins             *common.ShardedSyncMap
	AssetS3Folders           *common.ShardedSyncMap
	Admin                    *admin.Admin
	JsConsumer               jetstream.Consumer
	log                      *logger.Logger
	NumReplicas              int
	FunctionsTimeout         int // Timeout for function execution in milliseconds
	ReplicaIndex             int
	ShardIndex               int
	IsLeader                 bool
	Nats                     *nats.Conn
	JetStream                jetstream.JetStream
	NumStreamReplicas        int
	DBPool                   *pgxpool.Pool
	DBReadPool               *pgxpool.Pool
	DuckdbPool               *sql.DB
	S3Client                 *s3.Client
	S3BucketName             string
	IotDataCh                chan common.ThingData
	IotDataCancel            context.CancelFunc
	Mode                     string
	PlatformEmailUsername    string
	PlatformEmailPassword    string
	PlatformTelegramBotToken string
	EncryptionSecretKey      string
	LlmProviderApiKey        string
	LlmProviderUrl           string
	DefaultLlmModel          string
	DefaultLlmTemperature    float32
	DefaultLlmTopK           int32
	DefaultLlmTopP           float32
	LlmMaxTokens             int
	McpServersPath           string
	MaxChatMessagesPerUser   int
	PipelinesDataPath        string
	LeaderKvStore            *nats_pkg.KVStore
	// Knowledge is the groups' knowledge bases (RAG); nil when off.
	Knowledge *rag.Service
	// AgentData serves the agents' sensor history and asset states; nil
	// when off (no IoT DB, or its endpoint did not start).
	AgentData *agentdata.Service
	// GpuCapable: this replica can run ONNX models on CUDA (see gpu.go).
	GpuCapable bool
	GpuReason  string
	// functionHttp is the Function nodes' HTTP client (function_http.go).
	functionHttp *http.Client
}

func CreateFlowsManager(
	ctx context.Context,
	config *config.Config,
	natsConn *nats.Conn,
	jetStream jetstream.JetStream,
	jsConsumer jetstream.Consumer,
	dbpool *pgxpool.Pool,
	dbReadPool *pgxpool.Pool,
	duckdbPool *sql.DB,
	s3Client *s3.Client,
	admin *admin.Admin,
	log *logger.Logger,
) *FlowsManager {
	secretEncryptionKey := config.EncryptionSecretKey
	orgs := admin.GetOrgs(ctx, secretEncryptionKey)
	groups := admin.GetGroups(ctx)
	assets := admin.GetAssets(ctx)
	notificationChannels := admin.GetNotificationChannels(ctx)
	topics := admin.GetTopics(ctx)
	mlModels := admin.GetMlModels(ctx)
	digitalTwins := admin.GetDigitalTwins(ctx)
	assetsTopics := admin.GetAssetTopics(ctx)
	digitalTwinTopics := admin.GetDigitalTwinTopics(ctx)
	assetS3Folders := admin.GetAssetS3Folders(ctx)

	iotDataCh := make(chan common.ThingData, config.IotDataBatchSize)
	iotDataCtx, iotDataCancel := context.WithCancel(ctx)

	b := iotdb.NewBatcher(
		iotDataCtx,
		dbpool,
		iotDataCh,
		config.IotDataNumWorkers,
		config.IotDataBatchSize,
		200*time.Millisecond,
		log,
	)
	go b.Start()

	// history of the alarms and approvals (iot_data.alarm, iot_data.approval)
	iotdb.StartHistoryRecorder(iotDataCtx, dbpool, log)

	leaderKvStore, err := nats_pkg.CreateLeaderKeyValueStore(
		ctx,
		config.ShardIndex,
		10*time.Second,
		log,
		jetStream,
		config.NumStreamReplicas,
	)
	if err != nil {
		log.Fatalf("Failed to create leader KV store: %v", err)
	}

	exportMcpS3Env(config.AwsS3)

	knowledge, err := rag.NewService(ctx, config, s3Client, log)
	if err != nil {
		log.Errorf("Knowledge bases disabled: %v", err)
		knowledge = nil
	}
	if knowledge != nil {
		if err := knowledge.StartSearchServer(ctx); err != nil {
			log.Errorf("Knowledge bases disabled: %v", err)
			knowledge = nil
		}
	}

	flowManager := FlowsManager{
		Orgs:                     common.NewShardedSyncMap(config.ShardCount),
		Groups:                   common.NewShardedSyncMap(config.ShardCount),
		Assets:                   common.NewShardedSyncMap(config.ShardCount),
		NotificationChannels:     common.NewShardedSyncMap(config.ShardCount),
		Topics:                   common.NewShardedSyncMap(config.ShardCount),
		AssetTopicsRef:           common.NewShardedSyncMap(config.ShardCount),
		DigitalTwinTopicsRef:     common.NewShardedSyncMap(config.ShardCount),
		MLModels:                 common.NewShardedSyncMap(config.ShardCount),
		DigitalTwins:             common.NewShardedSyncMap(config.ShardCount),
		AssetS3Folders:           common.NewShardedSyncMap(config.ShardCount),
		NumReplicas:              config.NumReplicas,
		ReplicaIndex:             config.ReplicaIndex,
		ShardIndex:               config.ShardIndex,
		FunctionsTimeout:         config.FunctionsTimeout,
		S3BucketName:             config.AwsS3.Bucket,
		Admin:                    admin,
		JsConsumer:               jsConsumer,
		S3Client:                 s3Client,
		Nats:                     natsConn,
		JetStream:                jetStream,
		NumStreamReplicas:        config.NumStreamReplicas,
		DBPool:                   dbpool,
		DBReadPool:               dbReadPool,
		DuckdbPool:               duckdbPool,
		IotDataCh:                iotDataCh,
		IotDataCancel:            iotDataCancel,
		Mode:                     config.Mode,
		PlatformEmailUsername:    config.PlatformEmailUsername,
		PlatformEmailPassword:    config.PlatformEmailPassword,
		PlatformTelegramBotToken: config.PlatformTelegramBotToken,
		EncryptionSecretKey:      secretEncryptionKey,
		DefaultLlmModel:          config.DefaultLlmModel,
		DefaultLlmTemperature:    config.DefaultLlmTemperature,
		LlmMaxTokens:             config.LlmMaxTokens,
		McpServersPath:           config.McpServersPath,
		MaxChatMessagesPerUser:   config.MaxChatMessagesPerUser,
		PipelinesDataPath:        config.PipelinesDataPath,
		LeaderKvStore:            leaderKvStore,
		Knowledge:                knowledge,
		log:                      log,
	}

	flowManager.AddOrgs(ctx, orgs)
	flowManager.AddGroups(ctx, groups)
	flowManager.AddAssets(ctx, assets)
	flowManager.AddNotificationChannels(notificationChannels)
	flowManager.AddTopics(topics)
	flowManager.AddAssetTopicsRef(assetsTopics)
	flowManager.AddDigitalTwinTopicsRef(digitalTwinTopics)
	flowManager.AddAssetS3Folders(ctx, assetS3Folders)
	flowManager.AddMlModels(ctx, mlModels)
	// The agents' sensor history and asset states: before the digital
	// twins, whose AiAgent nodes give their MCP servers its address.
	flowManager.startAgentData(ctx, config.AgentData.Addr)
	flowManager.initFunctionHttp(config.FunctionHttp, log)
	// Before the digital twins: it decides which pipelines live here.
	flowManager.initGpuCapability(ctx)
	if knowledge != nil {
		// Embeddings on this replica's GPU for the groups allowed one. Set
		// before reconcileKnowledgeBases, whose indexing starts at once.
		fm := &flowManager
		knowledge.SetGPUPolicy(func(groupID string) bool {
			return fm.GpuCapable && fm.groupGpuAllowed(groupID)
		})
		knowledge.SetRAGPolicy(fm.groupRagAllowed)
	}
	flowManager.AddDigitalTwins(ctx, digitalTwins)
	flowManager.AddFemResultsInDigitalTwins(ctx)
	flowManager.reconcileKnowledgeBases(ctx)
	if knowledge != nil {
		knowledge.Preload(flowManager.groupIDs())
	}

	flowManager.Listen(ctx)
	flowManager.StartNodes(ctx)

	return &flowManager
}

func (fm *FlowsManager) Log() *logger.Logger {
	return fm.log
}

func (fm *FlowsManager) GetMode() string {
	return fm.Mode
}

func (fm *FlowsManager) GetPlatformEmailUsername() string {
	return fm.PlatformEmailUsername
}

func (fm *FlowsManager) GetPlatformEmailPassword() string {
	return fm.PlatformEmailPassword
}

func (fm *FlowsManager) GetPlatformTelegramBotToken() string {
	return fm.PlatformTelegramBotToken
}

func (fm *FlowsManager) getSettingFieldForGroupNotificationChannel(groupId string, channelType string) (map[string]interface{}, error) {
	group := fm.GetGroup(groupId)
	if group == nil {
		fm.Log().Errorf("Group with ID %s not found", groupId)
		return nil, fmt.Errorf("group not found")
	}

	var notificationChannel *common.NotificationChannel = nil
	switch channelType {
	case "email":
		notificationChannelId := group.EmailNotificationChannelId
		notificationChannel = fm.GetNotificationChannel(notificationChannelId)
	case "telegram":
		notificationChannelId := group.TelegramNotificationChannelId
		notificationChannel = fm.GetNotificationChannel(notificationChannelId)
	}

	if notificationChannel == nil {
		fm.Log().Errorf("Notification channel of type '%s' for group %s not found", channelType, groupId)
		return nil, fmt.Errorf("notification channel not found")
	}

	if notificationChannel.Type != channelType {
		fm.Log().Errorf("Notification channel with ID %s is not of type '%s' for group %s", notificationChannel.Id, channelType, groupId)
		return nil, fmt.Errorf("notification channel type mismatch")
	}

	var settings map[string]interface{}
	if err := json.Unmarshal([]byte(notificationChannel.Settings), &settings); err != nil {
		fm.Log().Errorf("Failed to unmarshal settings for notification channel %s: %v", notificationChannel.Id, err)
		return nil, fmt.Errorf("failed to unmarshal settings")
	}

	return settings, nil

}

func (fm *FlowsManager) GetGroupNotificationEmail(groupId string) string {
	settings, err := fm.getSettingFieldForGroupNotificationChannel(groupId, "email")
	if err != nil {
		fm.Log().Errorf("Failed to get settings for group %s: %v", groupId, err)
		return ""
	}

	if addresses, ok := settings["addresses"].(string); ok && len(addresses) > 0 {
		return strings.Split(addresses, ",")[0]
	}

	fm.Log().Errorf("No email addresses found in settings for notification channel of group %s", groupId)
	return ""

}

func (fm *FlowsManager) GetGroupTelegramChatID(groupId string) int64 {
	settings, err := fm.getSettingFieldForGroupNotificationChannel(groupId, "telegram")
	if err != nil {
		fm.Log().Errorf("Failed to get settings for group %s: %v", groupId, err)
		return 0
	}

	if chatID, ok := settings["chatid"].(string); ok {
		chatIDInt, err := strconv.ParseInt(chatID, 10, 64)
		if err != nil {
			fm.Log().Errorf("Failed to parse chat ID for group %s: %v", groupId, err)
			return 0
		}
		return chatIDInt
	}

	fm.Log().Errorf("No chat ID found in settings for notification channel of group %s", groupId)
	return 0
}

func (fm *FlowsManager) GetNatsClient() *nats.Conn {
	return fm.Nats
}

// surviving is a handler of NATS messages whose panic is written to the log and ends only that message (NATS runs
// the handlers in its own goroutines: a panic there would end the process).
func (fm *FlowsManager) surviving(subject string, handler nats.MsgHandler) nats.MsgHandler {
	return func(msg *nats.Msg) {
		defer common.Survive(fm.log, "message on "+subject)
		handler(msg)
	}
}

func (fm *FlowsManager) NatsSubscribe(subject string, handler nats.MsgHandler) (*nats.Subscription, error) {
	subscription, err := fm.Nats.Subscribe(subject, fm.surviving(subject, handler))
	if err != nil {
		fm.log.Errorf("Failed to subscribe to subject %s: %v", subject, err)
		return nil, err
	}
	return subscription, nil
}

func (fm *FlowsManager) NatsQueueSubscribe(subject, queue string, handler nats.MsgHandler) (*nats.Subscription, error) {
	subscription, err := fm.Nats.QueueSubscribe(subject, queue, fm.surviving(subject, handler))
	if err != nil {
		fm.log.Errorf("Failed to queue subscribe to subject %s with queue %s: %v", subject, queue, err)
		return nil, err
	}
	return subscription, nil
}

func (fm *FlowsManager) NatsPublish(subject string, msg []byte) error {
	// the pipeline logs (dtmlog) are also kept, for the control room (pipelinelog)
	pipelinelog.Keep(subject, msg)
	if err := fm.Nats.Publish(subject, msg); err != nil {
		fm.log.Errorf("Failed to publish message to subject %s: %v", subject, err)
		return err
	}
	return nil
}

func (fm *FlowsManager) NatsPublishWithHeaders(subject string, header nats.Header, data []byte) error {
	msg := &nats.Msg{
		Subject: subject,
		Header:  header,
		Data:    data,
	}
	if err := fm.Nats.PublishMsg(msg); err != nil {
		fm.log.Errorf("Failed to publish message to subject %s: %v", subject, err)
		return err
	}
	return nil
}

func (fm *FlowsManager) isPipelineInitialized(ctx context.Context, digitalTwin *common.DigitalTwin) bool {
	kvstore := fm.GetDigitalTwinKvStore(digitalTwin.Id)
	orgHash := fm.GetOrg(digitalTwin.OrgId).OrgHash
	key := fmt.Sprintf("org_%s.dt_%s.kvstore.%s", orgHash, digitalTwin.DigitalTwinUid, "pipeline_initialized")

	var isPipelineInitialized bool
	err := kvstore.GetValue(ctx, key, &isPipelineInitialized)
	if err != nil {
		return false
	}

	return isPipelineInitialized
}

func (fm *FlowsManager) setPipelineInitialized(ctx context.Context, digitalTwin *common.DigitalTwin, isPipelineInitialized bool) error {
	kvstore := fm.GetDigitalTwinKvStore(digitalTwin.Id)
	orgHash := fm.GetOrg(digitalTwin.OrgId).OrgHash
	key := fmt.Sprintf("org_%s.dt_%s.kvstore.%s", orgHash, digitalTwin.DigitalTwinUid, "pipeline_initialized")

	err := kvstore.SetValue(ctx, key, isPipelineInitialized)
	if err != nil {
		fm.log.Errorf("Failed to set pipeline_initialized in kvstore for digital twin %s: %v", digitalTwin.Id, err)
		return err
	}
	fm.log.Infof("Pipeline initialization set to %v for digital twin %s", isPipelineInitialized, digitalTwin.Id)

	return nil
}

func (fm *FlowsManager) GetFunctionsTimeout() int {
	return fm.FunctionsTimeout
}

func (fm *FlowsManager) GetReplicaIndex() int {
	return fm.ReplicaIndex
}

func (fm *FlowsManager) GetEncryptionSecretKey() string {
	return fm.EncryptionSecretKey
}

func (fm *FlowsManager) GetOrgLlmEnabled(orgId string) bool {
	org := fm.GetOrg(orgId)
	if org == nil {
		fm.log.Error("Org with ID %s not found", orgId)
		return false
	}
	return org.LlmEnabled
}

func (fm *FlowsManager) GetOrgLlmProviderApiKey(orgId string) string {
	org := fm.GetOrg(orgId)
	if org == nil {
		fm.log.Error("Org with ID %s not found", orgId)
		return ""
	}
	return org.LlmProviderApiKey
}

func (fm *FlowsManager) GetOrgLlmProviderUrl(orgId string) string {
	org := fm.GetOrg(orgId)
	if org == nil {
		fm.log.Error("Org with ID %s not found", orgId)
		return ""
	}
	return org.LlmProviderUrl
}

// GetOrgLlmProviderType is the API of the organization's LLM provider:
// "openai" (any OpenAI-compatible API: OpenAI, OpenRouter, Groq...),
// "anthropic", "google", "ollama", "azure", "deepseek" or "bedrock".
func (fm *FlowsManager) GetOrgLlmProviderType(orgId string) string {
	org := fm.GetOrg(orgId)
	if org == nil || org.LlmProviderType == "" {
		return "openai"
	}
	return org.LlmProviderType
}

// GetOrgLlmAllowedModels are the models the organization's AI nodes may
// use; empty: any the provider offers.
func (fm *FlowsManager) GetOrgLlmAllowedModels(orgId string) []string {
	org := fm.GetOrg(orgId)
	if org == nil {
		return nil
	}
	return org.LlmAllowedModels
}

func (fm *FlowsManager) GetGroupLlmEnabled(groupId string) bool {
	group := fm.GetGroup(groupId)
	return group.LlmEnabled
}

func (fm *FlowsManager) GetDefaultLlmModel() string {
	return fm.DefaultLlmModel
}

func (fm *FlowsManager) GetDefaultLlmTemperature() float32 {
	return fm.DefaultLlmTemperature
}

func (fm *FlowsManager) GetDefaultLlmTopK() int32 {
	return fm.DefaultLlmTopK
}

func (fm *FlowsManager) GetDefaultLlmTopP() float32 {
	return fm.DefaultLlmTopP
}

func (fm *FlowsManager) GetLlmMaxTokens() int {
	return fm.LlmMaxTokens
}

func (fm *FlowsManager) GetMcpServersPath() string {
	return fm.McpServersPath
}

func (fm *FlowsManager) GetPipelinesDataPath() string {
	return fm.PipelinesDataPath
}

func (fm *FlowsManager) GetMaxChatMessagesPerUser() int {
	return fm.MaxChatMessagesPerUser
}

func (fm *FlowsManager) GetFemResultsPath(orgId string, groupId string, digitalTwinId string) string {
	if fm.PipelinesDataPath == "" {
		return ""
	}

	org := fmt.Sprintf("org_%s", orgId)
	group := fmt.Sprintf("group_%s", groupId)
	digitalTwin := fmt.Sprintf("dt_%s", digitalTwinId)
	return filepath.Join(fm.PipelinesDataPath, org, group, "digital_twins", digitalTwin, "femResults")
}

func (fm *FlowsManager) GetDigitalTwinFolder(orgId string, groupId string, digitalTwinId string) string {
	if fm.PipelinesDataPath == "" {
		return ""
	}

	org := fmt.Sprintf("org_%s", orgId)
	group := fmt.Sprintf("group_%s", groupId)
	digitalTwin := fmt.Sprintf("dt_%s", digitalTwinId)
	return filepath.Join(fm.PipelinesDataPath, org, group, "digital_twins", digitalTwin)

}

func (fm *FlowsManager) GetLeaderKvStore() jetstream.KeyValue {
	return fm.LeaderKvStore.GetNatsKeyValue()
}

func (fm *FlowsManager) SendToIotDataChannel(data common.ThingData) {
	fm.IotDataCh <- data
}

func (fm *FlowsManager) GetDbPool() *pgxpool.Pool {
	return fm.DBPool
}

func (fm *FlowsManager) GetDbReadPool() *pgxpool.Pool {
	return fm.DBReadPool
}

// the roles of the users in the groups, for a minute (CanOperateGroup)
type groupRoleEntry struct {
	role string
	at   time.Time
}

var groupRoles sync.Map // "<groupId>/<login>" -> groupRoleEntry

const groupRoleTTL = time.Minute

func (fm *FlowsManager) CanOperateGroup(ctx context.Context, groupId string, login string) (bool, error) {
	key := groupId + "/" + login
	if e, ok := groupRoles.Load(key); ok && time.Since(e.(groupRoleEntry).at) < groupRoleTTL {
		role := e.(groupRoleEntry).role
		return role == "Editor" || role == "Admin", nil
	}
	if fm.Admin == nil {
		return false, fmt.Errorf("the platform administration is not available")
	}
	role, err := fm.Admin.GetGroupRole(ctx, groupId, login)
	if err != nil {
		return false, err
	}
	groupRoles.Store(key, groupRoleEntry{role: role, at: time.Now()})
	return role == "Editor" || role == "Admin", nil
}

// GetSubassets: see common.Manager.
func (fm *FlowsManager) GetSubassets(ctx context.Context, groupId, assetId string) ([]common.Subasset, error) {
	if fm.Admin == nil {
		return nil, fmt.Errorf("the platform administration is not available")
	}
	return fm.Admin.GetSubassets(ctx, groupId, assetId)
}

// SaveSlideScene: see common.Manager.
func (fm *FlowsManager) SaveSlideScene(ctx context.Context, groupId, digitalTwinId string, slideId string, body map[string]any) (bool, error) {
	if fm.Admin == nil {
		return false, fmt.Errorf("the platform administration is not available")
	}
	return fm.Admin.SaveSlideScene(ctx, groupId, digitalTwinId, slideId, body)
}

// SlideScene: see common.Manager.
func (fm *FlowsManager) SlideScene(ctx context.Context, groupId, digitalTwinId string, slideId string) (string, []byte, error) {
	if fm.Admin == nil {
		return "", nil, fmt.Errorf("the platform administration is not available")
	}
	return fm.Admin.SlideScene(ctx, groupId, digitalTwinId, slideId)
}

// RemoveSlideScene: see common.Manager.
func (fm *FlowsManager) RemoveSlideScene(ctx context.Context, groupId, digitalTwinId string, slideId string) (bool, error) {
	if fm.Admin == nil {
		return false, fmt.Errorf("the platform administration is not available")
	}
	return fm.Admin.RemoveSlideScene(ctx, groupId, digitalTwinId, slideId)
}

// RemoveSlideFemModel: see common.Manager.
func (fm *FlowsManager) RemoveSlideFemModel(ctx context.Context, groupId, digitalTwinId string, slideId, fem string) (bool, error) {
	if fm.Admin == nil {
		return false, fmt.Errorf("the platform administration is not available")
	}
	return fm.Admin.RemoveSlideFemModel(ctx, groupId, digitalTwinId, slideId, fem)
}

// SlideFemModels: see common.Manager.
// FemJobRequest: see common.Manager.
func (fm *FlowsManager) FemJobRequest(ctx context.Context, method, path string, body any) (int, []byte, error) {
	if fm.Admin == nil {
		return 0, nil, fmt.Errorf("the platform administration is not available")
	}
	return fm.Admin.FemJobRequest(ctx, method, path, body)
}

func (fm *FlowsManager) SlideFemModels(ctx context.Context, groupId, digitalTwinId string, slideId string) ([]string, error) {
	if fm.Admin == nil {
		return nil, fmt.Errorf("the platform administration is not available")
	}
	models, err := fm.Admin.GetSlideModels(ctx, groupId, digitalTwinId)
	if err != nil {
		return nil, err
	}
	var names []string
	for _, m := range models {
		if m.SlideId == slideId {
			for _, f := range m.FemModels {
				names = append(names, f.Name)
			}
		}
	}
	return names, nil
}

func (fm *FlowsManager) GetTelegramApprover(ctx context.Context, groupId string, telegramUserId int64) (string, error) {
	if fm.Admin == nil {
		return "", fmt.Errorf("the platform administration is not available")
	}
	return fm.Admin.GetTelegramApprover(ctx, groupId, telegramUserId)
}

func (fm *FlowsManager) GetS3Client() *s3.Client {
	return fm.S3Client
}

func (fm *FlowsManager) GetDuckdbPool() *sql.DB {
	return fm.DuckdbPool
}

func (fm *FlowsManager) GetS3BucketName() string {
	return fm.S3BucketName
}

func (fm *FlowsManager) GracefullyShutdown(ctx context.Context) {
	fm.log.Info("FlowsManager is shutting down gracefully...")

	var wg sync.WaitGroup

	wg.Add(1)
	go func() {
		defer wg.Done()
		fm.StopPipelines(ctx)
		fm.IotDataCancel()
	}()

	wg.Add(1)
	go func() {
		defer wg.Done()
		fm.StopTelegramBots(ctx)
	}()

	wg.Wait()
	fm.log.Info("FlowsManager shutdown complete")
}
