package admin

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	neturl "net/url"
	"pipelines/agentdata/graphtext"
	"pipelines/common"
	"pipelines/config"
	"pipelines/logger"
	"pipelines/utils"

	"strings"
	"sync"
	"time"
)

type Admin struct {
	baseUrl          string
	httpClient       *http.Client
	accessToken      string
	accessExpiry     time.Time
	refreshToken     string
	refreshExpiry    time.Time
	refreshThreshold time.Duration
	mutex            sync.RWMutex
	onTokenRefresh   func(LoginResponse)
	onAuthError      func(error)
	stopRefresh      chan struct{}
	refreshOnce      sync.Once

	userName string
	password string
	log      *logger.Logger
}

func CreateAdmin(cfg *config.Config, log *logger.Logger) (*Admin, error) {
	baseUrl := "http://admin_api:3200"
	if cfg.Mode == "local" {
		baseUrl = fmt.Sprintf("https://%s/admin_api", cfg.DomainName)
	}

	httpClient := &http.Client{
		Timeout: 20 * time.Second,
	}

	admin := &Admin{
		baseUrl:          baseUrl,
		userName:         cfg.AdminUsername,
		password:         cfg.AdminPassword,
		httpClient:       httpClient,
		refreshThreshold: time.Duration(cfg.RefreshThreshold) * time.Minute,
		log:              log,
	}

	err := admin.Login()
	if err != nil {
		return nil, fmt.Errorf("failed to login: %v", err)
	}

	admin.OnTokenRefresh(func(tokens LoginResponse) {
		duration := time.Until(admin.accessExpiry)
		log.Infof("Tokens refreshed successfully. New access token expires in %.2f seconds", duration.Seconds())
	})

	admin.OnAuthError(func(err error) {
		log.Errorf("Authentication error: %v", err)
	})

	log.Infof("Orgs flows admin created successfully")

	return admin, nil
}

func (a *Admin) GetOrgs(ctx context.Context, secretEncryptionKey string) []*common.Org {
	var orgs []*common.Org
	url := fmt.Sprintf("%s/organizations/full_info", a.baseUrl)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to get orgs: %v", err)
		return nil
	}

	err = utils.UnmarshalData(response, &orgs)
	if err != nil {
		a.log.Errorf("failed to unmarshal orgs: %v", err)
		return nil
	}

	for _, org := range orgs {
		a.decryptLlmKeys(org, secretEncryptionKey)
		if org.TelegramEnabled {
			if org.HashedTelegramBotToken != "" {
				hashedTelegramBotToken := org.HashedTelegramBotToken
				telegramBotToken, _ := utils.Decrypt(hashedTelegramBotToken, secretEncryptionKey)
				org.TelegramBotToken = telegramBotToken
			}
			if org.HashedTelegramWebhookSecretToken != "" {
				hashedTelegramWebhookSecretToken := org.HashedTelegramWebhookSecretToken
				telegramWebhookSecretToken, _ := utils.Decrypt(hashedTelegramWebhookSecretToken, secretEncryptionKey)
				org.TelegramWebhookSecretToken = telegramWebhookSecretToken
			}
		}
	}

	return orgs
}

// decryptLlmKeys decrypts the keys of the LLM providers of an organization, whose context is the account and the provider
// (admin_api llmProvider.ts). A provider whose key cannot be decrypted is left without it: its nodes say so.
func (a *Admin) decryptLlmKeys(org *common.Org, secretEncryptionKey string) {
	for i := range org.LlmProviders {
		p := &org.LlmProviders[i]
		if p.EncryptedKey == "" {
			continue
		}
		keyContext := fmt.Sprintf("account:%s:llm:%s", org.AccountId, p.Id)
		key, err := utils.DecryptWithContext(p.EncryptedKey, secretEncryptionKey, &keyContext)
		if err != nil {
			a.log.Errorf("the key of the LLM provider %s of org %s could not be decrypted: %v", p.Name, org.Id, err)
			continue
		}
		p.ApiKey = key
	}
}

func (a *Admin) GetOrg(ctx context.Context, orgId string, secretEncryptionKey string) *common.Org {
	url := fmt.Sprintf("%s/organization_full_info/id/%s", a.baseUrl, orgId)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to get org %s: %v", orgId, err)
		return nil
	}

	var org common.Org
	err = utils.UnmarshalData(response, &org)
	if err != nil {
		a.log.Errorf("failed to unmarshal org %s: %v", orgId, err)
		return nil
	}
	a.decryptLlmKeys(&org, secretEncryptionKey)

	if org.TelegramEnabled && org.HashedTelegramBotToken != "" {
		hashedTelegramBotToken := org.HashedTelegramBotToken
		telegramBotToken, err := utils.Decrypt(hashedTelegramBotToken, secretEncryptionKey)
		if err != nil {
			a.log.Errorf("failed to decrypt Telegram bot token for org %s: %v", orgId, err)
			return nil
		}
		org.TelegramBotToken = telegramBotToken
	}

	if org.TelegramWebhookSecretToken != "" && org.HashedTelegramWebhookSecretToken != "" {
		hashedTelegramWebhookSecretToken := org.HashedTelegramWebhookSecretToken
		telegramWebhookSecretToken, err := utils.Decrypt(hashedTelegramWebhookSecretToken, secretEncryptionKey)
		if err != nil {
			a.log.Errorf("failed to decrypt Telegram webhook secret token for org %s: %v", orgId, err)
			return nil
		}
		org.TelegramWebhookSecretToken = telegramWebhookSecretToken
	}

	return &org
}

func (a *Admin) GetGroups(ctx context.Context) []*common.Group {
	var groups []*common.Group
	url := fmt.Sprintf("%s/groups/user_managed", a.baseUrl)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to get groups: %v", err)
		return nil
	}

	err = utils.UnmarshalData(response, &groups)
	if err != nil {
		a.log.Errorf("failed to unmarshal groups: %v", err)
		return nil
	}

	return groups
}

func (a *Admin) GetGroup(ctx context.Context, groupId string) *common.Group {
	url := fmt.Sprintf("%s/group_user_managed/%s", a.baseUrl, groupId)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to get group %s: %v", groupId, err)
		return nil
	}

	var group common.Group
	err = utils.UnmarshalData(response, &group)
	if err != nil {
		a.log.Errorf("failed to unmarshal group %s: %v", groupId, err)
		return nil
	}

	return &group
}

func (a *Admin) GetNotificationChannels(ctx context.Context) []*common.NotificationChannel {
	var channels []*common.NotificationChannel
	url := fmt.Sprintf("%s/notification_channels", a.baseUrl)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to get notification channels: %v", err)
		return nil
	}

	err = utils.UnmarshalData(response, &channels)
	if err != nil {
		a.log.Errorf("failed to unmarshal notification channels: %v", err)
		return nil
	}

	return channels
}

func (a *Admin) GetNotificationChannel(ctx context.Context, channelId string) *common.NotificationChannel {
	url := fmt.Sprintf("%s/notification_channel/%s", a.baseUrl, channelId)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to get notification channel %s: %v", channelId, err)
		return nil
	}

	var channel common.NotificationChannel
	err = utils.UnmarshalData(response, &channel)
	if err != nil {
		a.log.Errorf("failed to unmarshal notification channel %s: %v", channelId, err)
		return nil
	}

	return &channel
}

func (a *Admin) GetAssets(ctx context.Context) []*common.Asset {
	var assets []*common.Asset
	url := fmt.Sprintf("%s/assets/user_managed", a.baseUrl)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to get assets: %v", err)
		return nil
	}

	err = utils.UnmarshalData(response, &assets)
	if err != nil {
		a.log.Errorf("failed to unmarshal assets: %v", err)
		return nil
	}

	return assets
}

func (a *Admin) GetSensor(ctx context.Context, groupId string, sensorId string) *common.Sensor {
	url := fmt.Sprintf("%s/sensor/%s/id/%s", a.baseUrl, groupId, sensorId)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to get sensor %s: %v", sensorId, err)
		return nil
	}

	var sensor common.Sensor
	err = utils.UnmarshalData(response, &sensor)
	if err != nil {
		a.log.Errorf("failed to unmarshal sensor %s: %v", sensorId, err)
		return nil
	}

	return &sensor
}

func (a *Admin) GetSensors(ctx context.Context) []*common.Sensor {
	var sensors []*common.Sensor
	url := fmt.Sprintf("%s/sensors/user_managed", a.baseUrl)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to get sensors: %v", err)
		return nil
	}
	err = utils.UnmarshalData(response, &sensors)
	if err != nil {
		a.log.Errorf("failed to unmarshal sensors: %v", err)
		return nil
	}

	return sensors
}

// GetSubassets returns the subassets of an asset in the asset graph of its
// group (docs/grafo_assets.md), with their path of folders and the subjects
// of their geolocation sensors.
func (a *Admin) GetSubassets(ctx context.Context, groupId, assetId string) ([]common.Subasset, error) {
	var subassets []common.Subasset
	url := fmt.Sprintf("%s/asset_graph/%s/subassets/%s", a.baseUrl, groupId, assetId)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		return nil, fmt.Errorf("failed to get the subassets of asset %s: %w", assetId, err)
	}
	if err := utils.UnmarshalData(response, &subassets); err != nil {
		return nil, fmt.Errorf("failed to unmarshal the subassets of asset %s: %w", assetId, err)
	}
	return subassets, nil
}

// GetAssetGraph returns the asset graph of a group (docs/grafo_assets.md):
// its folders, assets, devices, topics and sensors and their edges.
func (a *Admin) GetAssetGraph(ctx context.Context, groupId string) (*graphtext.Graph, error) {
	var graph graphtext.Graph
	url := fmt.Sprintf("%s/asset_graph/%s", a.baseUrl, groupId)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		return nil, fmt.Errorf("failed to get the asset graph of group %s: %w", groupId, err)
	}
	if err := utils.UnmarshalData(response, &graph); err != nil {
		return nil, fmt.Errorf("failed to unmarshal the asset graph of group %s: %w", groupId, err)
	}
	return &graph, nil
}

// GetSensorsInGroup returns the sensors of a group, with their
// measurements (the agents' sensor_history MCP server lists them).
func (a *Admin) GetSensorsInGroup(ctx context.Context, groupId string) ([]*common.Sensor, error) {
	var sensors []*common.Sensor
	url := fmt.Sprintf("%s/sensors_in_group/%s", a.baseUrl, groupId)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		return nil, fmt.Errorf("failed to get the sensors of group %s: %w", groupId, err)
	}
	if err := utils.UnmarshalData(response, &sensors); err != nil {
		return nil, fmt.Errorf("failed to unmarshal the sensors of group %s: %w", groupId, err)
	}
	return sensors, nil
}

func (a *Admin) GetTopics(ctx context.Context) []*common.Topic {
	var topics []*common.Topic
	url := fmt.Sprintf("%s/topics/user_managed", a.baseUrl)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to get topics: %v", err)
		return nil
	}

	err = utils.UnmarshalData(response, &topics)
	if err != nil {
		a.log.Errorf("failed to unmarshal topics: %v", err)
		return nil
	}

	return topics
}

func (a *Admin) GetTopic(ctx context.Context, groupId string, topicId string) *common.Topic {
	url := fmt.Sprintf("%s/topic/%s/id/%s", a.baseUrl, groupId, topicId)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to get topic %s: %v", topicId, err)
		return nil
	}
	var topic common.Topic
	err = utils.UnmarshalData(response, &topic)
	if err != nil {
		a.log.Errorf("failed to unmarshal topic %s: %v", topicId, err)
		return nil
	}
	return &topic
}

func (a *Admin) GetMlModels(ctx context.Context) []*common.MLModel {
	var mlModels []*common.MLModel
	url := fmt.Sprintf("%s/ml_models/user_managed", a.baseUrl)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to get ML models: %v", err)
		return nil
	}
	err = utils.UnmarshalData(response, &mlModels)
	if err != nil {
		a.log.Errorf("failed to unmarshal ML models: %v", err)
		return nil
	}
	return mlModels
}

func (a *Admin) GetMlModel(ctx context.Context, groupId string, mlModelId string) *common.MLModel {
	url := fmt.Sprintf("%s/ml_model/%s/id/%s", a.baseUrl, groupId, mlModelId)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to get ML model %s: %v", mlModelId, err)
		return nil
	}
	var mlModel common.MLModel
	err = utils.UnmarshalData(response, &mlModel)
	if err != nil {
		a.log.Errorf("failed to unmarshal ML model %s: %v", mlModelId, err)
		return nil
	}
	return &mlModel
}

func (a *Admin) GetAsset(ctx context.Context, groupId string, assetId string) *common.Asset {
	url := fmt.Sprintf("%s/asset/%s/id/%s", a.baseUrl, groupId, assetId)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to get asset %s: %v", assetId, err)
		return nil
	}

	var asset common.Asset
	err = utils.UnmarshalData(response, &asset)
	if err != nil {
		a.log.Errorf("failed to unmarshal asset %s: %v", assetId, err)
		return nil
	}

	return &asset
}

func (a *Admin) GetAssetTopics(ctx context.Context) []*common.AssetTopic {
	var assetTopics []*common.AssetTopic
	url := fmt.Sprintf("%s/asset_topics/user_managed", a.baseUrl)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to get asset topics: %v", err)
		return nil
	}
	err = utils.UnmarshalData(response, &assetTopics)
	if err != nil {
		a.log.Errorf("failed to unmarshal asset topics: %v", err)
		return nil
	}
	return assetTopics
}

func (a *Admin) GetAssetTopicsByAssetId(ctx context.Context, groupId string, assetId string) []*common.AssetTopic {
	url := fmt.Sprintf("%s/asset_topic/%s/%s", a.baseUrl, groupId, assetId)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to get asset topic %s: %v", assetId, err)
		return nil
	}

	var assetTopics []*common.AssetTopic
	err = utils.UnmarshalData(response, &assetTopics)
	if err != nil {
		a.log.Errorf("failed to unmarshal asset topic %s: %v", assetId, err)
		return nil
	}

	return assetTopics
}

func (a *Admin) GetDigitalTwins(ctx context.Context) []*common.DigitalTwin {
	var digitalTwins []*common.DigitalTwin
	url := fmt.Sprintf("%s/digital_twins/user_managed", a.baseUrl)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to get digital twins: %v", err)
		return nil
	}

	err = utils.UnmarshalData(response, &digitalTwins)
	if err != nil {
		a.log.Errorf("failed to unmarshal digital twins: %v", err)
		return nil
	}

	return digitalTwins
}

func (a *Admin) GetDigitalTwin(ctx context.Context, groupId string, digitalTwinId string) *common.DigitalTwin {
	url := fmt.Sprintf("%s/digital_twin/%s/id/%s", a.baseUrl, groupId, digitalTwinId)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to get digital twin %s: %v", digitalTwinId, err)
		return nil
	}

	var digitalTwin common.DigitalTwin
	err = utils.UnmarshalData(response, &digitalTwin)
	if err != nil {
		a.log.Errorf("failed to unmarshal digital twin %s: %v", digitalTwinId, err)
		return nil
	}

	return &digitalTwin
}

func (a *Admin) GetDigitalTwinTopics(ctx context.Context) []*common.DigitalTwinTopic {
	var digitalTwinTopics []*common.DigitalTwinTopic
	url := fmt.Sprintf("%s/digital_twin_topics/user_managed", a.baseUrl)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to get digital twin topics: %v", err)
		return nil
	}
	err = utils.UnmarshalData(response, &digitalTwinTopics)
	if err != nil {
		a.log.Errorf("failed to unmarshal digital twin topics: %v", err)
		return nil
	}
	return digitalTwinTopics
}

func (a *Admin) GetDigitalTwinTopicsByDTid(ctx context.Context, groupId string, digitalTwinId string) []*common.DigitalTwinTopic {
	url := fmt.Sprintf("%s/digital_twin_topic/%s/%s", a.baseUrl, groupId, digitalTwinId)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to get digital twin topic %s: %v", digitalTwinId, err)
		return nil
	}

	var digitalTwinTopics []*common.DigitalTwinTopic
	err = utils.UnmarshalData(response, &digitalTwinTopics)
	if err != nil {
		a.log.Errorf("failed to unmarshal digital twin topic %s: %v", digitalTwinId, err)
		return nil
	}

	return digitalTwinTopics
}

func (a *Admin) GetNodes(ctx context.Context) []*common.NodeData {
	var nodes []*common.NodeData
	url := fmt.Sprintf("%s/nodes/user_managed", a.baseUrl)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to get nodes: %v", err)
		return nil
	}

	err = utils.UnmarshalData(response, &nodes)
	if err != nil {
		a.log.Errorf("failed to unmarshal nodes: %v", err)
		return nil
	}

	return nodes
}

func (a *Admin) GetNode(ctx context.Context, groupId string, nodeId string) *common.NodeData {
	url := fmt.Sprintf("%s/node/%s/id/%s", a.baseUrl, groupId, nodeId)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to get node %s: %v", nodeId, err)
		return nil
	}

	var node common.NodeData
	err = utils.UnmarshalData(response, &node)
	if err != nil {
		a.log.Errorf("failed to unmarshal node %s: %v", nodeId, err)
		return nil
	}

	return &node
}

func (a *Admin) GetWires(ctx context.Context) []*common.Wire {
	var wires []*common.Wire
	url := fmt.Sprintf("%s/wires/user_managed", a.baseUrl)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to get wires: %v", err)
		return nil
	}

	err = utils.UnmarshalData(response, &wires)
	if err != nil {
		a.log.Errorf("failed to unmarshal wires: %v", err)
		return nil
	}

	return wires
}

func (a *Admin) GetWire(ctx context.Context, groupId string, wireId string) *common.Wire {
	url := fmt.Sprintf("%s/wire/%s/id/%s", a.baseUrl, groupId, wireId)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to get wire %s: %v", wireId, err)
		return nil
	}

	var wire common.Wire
	err = utils.UnmarshalData(response, &wire)
	if err != nil {
		a.log.Errorf("failed to unmarshal wire %s: %v", wireId, err)
		return nil
	}

	return &wire
}

// slideSuffix is the query of a slide's 3D model (gltfFile, femResJson
// are a slide's): "" for the digital twin's own folders. fem: the FEM
// model of the slide whose files they are ("": the scene's).
// byEditorSuffix: an Editor asked for it in the chat (common.ByEditor), so the panel's option is not needed.
func byEditorSuffix(ctx context.Context) string {
	if common.IsByEditor(ctx) {
		return "&byEditor=1"
	}
	return ""
}

func slideSuffix(slideId, fem string) string {
	if slideId == "" {
		return ""
	}
	q := "?slide=" + neturl.QueryEscape(slideId)
	if fem != "" {
		q += "&fem=" + neturl.QueryEscape(fem)
	}
	return q
}

// GetS3DigitalTwinFolderInfo lists a folder of a digital twin; slideId:
// the slide whose 3D model the folder is (gltfFile, femResJson), fem its
// FEM model ("": the scene's).
func (a *Admin) GetS3DigitalTwinFolderInfo(ctx context.Context, groupId string, digitalTwinId string, folder string, slideId, fem string) []*common.S3FolderFileInfo {
	var folderInfo []*common.S3FolderFileInfo
	url := fmt.Sprintf("%s/digital_twin_file_list/%s/%s/%s%s", a.baseUrl, groupId, digitalTwinId, folder, slideSuffix(slideId, fem))
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to get s3 folder info: %v", err)
		return nil
	}

	err = utils.UnmarshalData(response, &folderInfo)
	if err != nil {
		a.log.Errorf("failed to unmarshal fem results info: %v", err)
		return nil
	}

	return folderInfo
}

func (a *Admin) GetS3MlModelFolderInfo(ctx context.Context, groupId string, mlModelId string) []*common.S3FolderFileInfo {
	var folderInfo []*common.S3FolderFileInfo
	url := fmt.Sprintf("%s/ml_model_file_list/%s/%s", a.baseUrl, groupId, mlModelId)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to get s3 folder info: %v", err)
		return nil
	}

	err = utils.UnmarshalData(response, &folderInfo)
	if err != nil {
		a.log.Errorf("failed to unmarshal fem results info: %v", err)
		return nil
	}

	return folderInfo
}

// DownloadDigitalTwinFile downloads one file of a digital twin's S3
// folder (gltfFile, femResJson of a slide's 3D model) through the admin
// API.
func (a *Admin) DownloadDigitalTwinFile(ctx context.Context, groupId string, digitalTwinId string, folder string, fileName string, slideId, fem string) ([]byte, error) {
	url := fmt.Sprintf("%s/digital_twin_download_file/%s/%s/%s/%s%s", a.baseUrl, groupId, digitalTwinId, folder,
		neturl.PathEscape(fileName), slideSuffix(slideId, fem))
	return utils.HttpGetWithJwt(ctx, url, a.accessToken)
}

// SaveSlideFemModel replaces a FEM model of a slide and its FEM results with the files that are in the folder incoming of
// the digital twin in the bucket (admin_api slideFemModel.ts); false: it already had that version.
func (a *Admin) SaveSlideFemModel(ctx context.Context, groupId string, digitalTwinId string, slideId, fem, version, incoming string) (bool, error) {
	body := map[string]any{"version": version, "incoming": incoming}
	a.mutex.RLock()
	token := a.accessToken
	a.mutex.RUnlock()
	url := fmt.Sprintf("%s/digital_twin_slide_fem_model/%s/%s%s", a.baseUrl, groupId, digitalTwinId, slideSuffix(slideId, fem)+byEditorSuffix(ctx))
	response, err := utils.HttpPutWithJwt(ctx, url, body, token)
	if err != nil {
		return false, err
	}
	var answer struct {
		Saved bool `json:"saved"`
	}
	if err := json.Unmarshal(response, &answer); err != nil {
		return false, fmt.Errorf("unexpected answer of admin_api: %w", err)
	}
	return answer.Saved, nil
}

// SaveSlideScene replaces the scene of a slide (admin_api slideScene.ts); false: it already had it.
func (a *Admin) SaveSlideScene(ctx context.Context, groupId string, digitalTwinId string, slideId string, body map[string]any) (bool, error) {
	a.mutex.RLock()
	token := a.accessToken
	a.mutex.RUnlock()
	url := fmt.Sprintf("%s/digital_twin_slide_scene/%s/%s%s", a.baseUrl, groupId, digitalTwinId, slideSuffix(slideId, ""))
	response, err := utils.HttpPutWithJwt(ctx, url, body, token)
	if err != nil {
		return false, err
	}
	var answer struct {
		Saved bool `json:"saved"`
	}
	if err := json.Unmarshal(response, &answer); err != nil {
		return false, fmt.Errorf("unexpected answer of admin_api: %w", err)
	}
	return answer.Saved, nil
}

// SlideScene is the file of the scene of a slide (admin_api slideScene.ts); fileName "": it has none.
func (a *Admin) SlideScene(ctx context.Context, groupId string, digitalTwinId string, slideId string) (string, []byte, error) {
	a.mutex.RLock()
	token := a.accessToken
	a.mutex.RUnlock()
	url := fmt.Sprintf("%s/digital_twin_slide_scene/%s/%s%s", a.baseUrl, groupId, digitalTwinId, slideSuffix(slideId, ""))
	// a scene of up to 50 MB: more than the 10 s of a request
	response, err := utils.HttpGetWithJwtTimeout(ctx, url, token, 2*time.Minute)
	if err != nil {
		return "", nil, err
	}
	var answer struct {
		FileName string `json:"fileName"`
		Data     []byte `json:"data"`
	}
	if err := json.Unmarshal(response, &answer); err != nil {
		return "", nil, fmt.Errorf("unexpected answer of admin_api: %w", err)
	}
	return answer.FileName, answer.Data, nil
}

// RemoveSlideScene leaves a slide without its scene (admin_api slideScene.ts); false: it had none.
func (a *Admin) RemoveSlideScene(ctx context.Context, groupId string, digitalTwinId string, slideId string) (bool, error) {
	a.mutex.RLock()
	token := a.accessToken
	a.mutex.RUnlock()
	url := fmt.Sprintf("%s/digital_twin_slide_scene/%s/%s%s", a.baseUrl, groupId, digitalTwinId, slideSuffix(slideId, ""))
	response, err := utils.HttpDeleteWithJwt(ctx, url, token)
	if err != nil {
		return false, err
	}
	var answer struct {
		Removed bool `json:"removed"`
	}
	if err := json.Unmarshal(response, &answer); err != nil {
		return false, fmt.Errorf("unexpected answer of admin_api: %w", err)
	}
	return answer.Removed, nil
}

// RemoveSlideFemModel removes a FEM model of a slide and its FEM results (admin_api, the same permission as to save
// it); false: there was none of that name.
func (a *Admin) RemoveSlideFemModel(ctx context.Context, groupId string, digitalTwinId string, slideId, fem string) (bool, error) {
	a.mutex.RLock()
	token := a.accessToken
	a.mutex.RUnlock()
	url := fmt.Sprintf("%s/digital_twin_slide_fem_model/%s/%s%s", a.baseUrl, groupId, digitalTwinId, slideSuffix(slideId, fem)+byEditorSuffix(ctx))
	response, err := utils.HttpDeleteWithJwt(ctx, url, token)
	if err != nil {
		return false, err
	}
	var answer struct {
		Removed bool `json:"removed"`
	}
	if err := json.Unmarshal(response, &answer); err != nil {
		return false, fmt.Errorf("unexpected answer of admin_api: %w", err)
	}
	return answer.Removed, nil
}

// SaveSlideGeoSet saves the geo set that waits in the folder incoming of the digital twin in the bucket in a slide
// (admin_api geoSets.ts); false: it already had that version.
func (a *Admin) SaveSlideGeoSet(ctx context.Context, groupId, digitalTwinId string, slideId, name, version, incoming string) (bool, error) {
	a.mutex.RLock()
	token := a.accessToken
	a.mutex.RUnlock()
	url := fmt.Sprintf("%s/digital_twin_slide_geo/%s/%s?slide=%s&geo=%s", a.baseUrl, groupId, digitalTwinId, neturl.QueryEscape(slideId), neturl.QueryEscape(name))
	response, err := utils.HttpPutWithJwt(ctx, url, map[string]any{"version": version, "incoming": incoming}, token)
	if err != nil {
		return false, err
	}
	var answer struct {
		Saved bool `json:"saved"`
	}
	if err := json.Unmarshal(response, &answer); err != nil {
		return false, fmt.Errorf("unexpected answer of admin_api: %w", err)
	}
	return answer.Saved, nil
}

// RemoveSlideGeoSet removes a geo set of a slide; false: there was none of that name.
func (a *Admin) RemoveSlideGeoSet(ctx context.Context, groupId, digitalTwinId string, slideId, name string) (bool, error) {
	a.mutex.RLock()
	token := a.accessToken
	a.mutex.RUnlock()
	url := fmt.Sprintf("%s/digital_twin_slide_geo/%s/%s?slide=%s&geo=%s", a.baseUrl, groupId, digitalTwinId, neturl.QueryEscape(slideId), neturl.QueryEscape(name))
	response, err := utils.HttpDeleteWithJwt(ctx, url, token)
	if err != nil {
		return false, err
	}
	var answer struct {
		Removed bool `json:"removed"`
	}
	if err := json.Unmarshal(response, &answer); err != nil {
		return false, fmt.Errorf("unexpected answer of admin_api: %w", err)
	}
	return answer.Removed, nil
}

// GetSlideModels lists the slides of a digital twin's Viewer that have a
// 3D model or FEM results, in the order of its layout.
func (a *Admin) GetSlideModels(ctx context.Context, groupId string, digitalTwinId string) ([]common.SlideModel, error) {
	url := fmt.Sprintf("%s/digital_twin_slide_models/%s/%s", a.baseUrl, groupId, digitalTwinId)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		return nil, err
	}
	var models []common.SlideModel
	if err := utils.UnmarshalData(response, &models); err != nil {
		return nil, err
	}
	return models, nil
}

func (a *Admin) GetAssetS3Folders(ctx context.Context) []*common.AssetS3Folder {
	var assetS3Folders []*common.AssetS3Folder
	url := fmt.Sprintf("%s/asset_s3_folders_with_history/user_managed", a.baseUrl)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to get asset s3 folders: %v", err)
		return nil
	}

	err = utils.UnmarshalData(response, &assetS3Folders)
	if err != nil {
		a.log.Errorf("failed to unmarshal asset s3 folders: %v", err)
		return nil
	}
	return assetS3Folders
}

func (a *Admin) GetAssetS3Folder(ctx context.Context, groupId string, assetId string, assetS3FolderId string) *common.AssetS3Folder {
	url := fmt.Sprintf("%s/asset_s3_folder/%s/%s/id/%s", a.baseUrl, groupId, assetId, assetS3FolderId)
	response, err := utils.HttpGetWithJwt(ctx, url, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to get asset s3 folder %s: %v", assetS3FolderId, err)
		return nil
	}

	var assetS3Folder common.AssetS3Folder
	err = utils.UnmarshalData(response, &assetS3Folder)
	if err != nil {
		a.log.Errorf("failed to unmarshal asset s3 folder %s: %v", assetS3FolderId, err)
		return nil
	}

	return &assetS3Folder
}

func (a *Admin) UpdateAssetS3FolderStatsById(ctx context.Context, groupId string, assetId string, folderName string, stats common.S3FolderStats) error {
	url := fmt.Sprintf("%s/asset_s3_folder_parquet_stats/%s/%s/%s", a.baseUrl, groupId, assetId, folderName)
	_, err := utils.HttpPatchWithJwt(ctx, url, stats, a.accessToken)
	if err != nil {
		a.log.Errorf("failed to update asset s3 folder stats for asset %s: %v", assetId, err)
		return err
	}
	return nil
}

// femJobClient takes the input of a FEM job, which may be large (admin_api takes up to 256 MB of it)
var femJobClient = &http.Client{Timeout: 3 * time.Minute}

// FemJobRequest calls admin_api's FEM jobs (docs/fem_runner.md): method and path after the base URL, such as
// "/fem_job/<groupId>". The status and the body of the answer, also when it refuses (4xx, 5xx); err only when there is
// no answer.
func (a *Admin) FemJobRequest(ctx context.Context, method, path string, body any) (int, []byte, error) {
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return 0, nil, err
		}
		reader = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, a.baseUrl+path, reader)
	if err != nil {
		return 0, nil, err
	}
	a.mutex.RLock()
	token := a.accessToken
	a.mutex.RUnlock()
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	resp, err := femJobClient.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	answer, err := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	return resp.StatusCode, answer, err
}

// GetGeoProviderKey is the encrypted key of a data provider of the maps that an organization may use, and the account it is
// of (admin_api geoProviderKey.ts); "" when it has none.
func (a *Admin) GetGeoProviderKey(ctx context.Context, orgId string, provider string) (accountId string, encryptedKey string, err error) {
	a.mutex.RLock()
	token := a.accessToken
	a.mutex.RUnlock()
	url := fmt.Sprintf("%s/geo_provider_key_secret/%s/%s", a.baseUrl, orgId, neturl.PathEscape(provider))
	response, err := utils.HttpGetWithJwt(ctx, url, token)
	if err != nil {
		if strings.Contains(err.Error(), "status code: 404") {
			return "", "", nil
		}
		return "", "", err
	}
	var answer struct {
		AccountId    string `json:"accountId"`
		EncryptedKey string `json:"encryptedKey"`
	}
	if err := json.Unmarshal(response, &answer); err != nil {
		return "", "", fmt.Errorf("unexpected answer of admin_api: %w", err)
	}
	return answer.AccountId, answer.EncryptedKey, nil
}
