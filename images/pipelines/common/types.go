package common

import (
	"context"
	"time"

	"pipelines/leader_election"
	nats_pkg "pipelines/nats"
	"pipelines/telegram"
)

type AdminMessage struct {
	Component string         `json:"component"` // org, group, asset, digitalTwin, flow, node
	Action    string         `json:"action"`    // create, update, delete
	Id        int            `json:"id"`        // ID of the org, group, asset, digitalTwin, flow, or node
	Context   map[string]any `json:"context"`   // Contextual information (e.g., groupId, orgId, assetId, digitalTwinId)
}

type Org struct {
	Id                               int                            `json:"id"`
	AccountId                        int                            `json:"accountId"`
	OrgHash                          string                         `json:"orgHash"`
	Name                             string                         `json:"name"`
	Acronym                          string                         `json:"acronym"`
	Role                             string                         `json:"role"`
	City                             string                         `json:"city"`
	BuildingId                       int                            `json:"buildingId"`
	LlmEnabled                       bool                           `json:"llmEnabled"`
	LlmProviderUrl                   string                         `json:"llmProviderUrl"`
	LlmProviderType                  string                         `json:"llmProviderType"`
	LlmAllowedModels                 []string                       `json:"llmAllowedModels"`
	HashedLlmProviderApiKey          string                         `json:"hashedLlmProviderApiKey"`
	LlmProviderApiKey                string                         `json:"llmProviderApiKey"`
	TelegramEnabled                  bool                           `json:"telegramEnabled"`
	HashedTelegramBotToken           string                         `json:"hashedTelegramBotToken"`
	TelegramBotToken                 string                         `json:"telegramBotToken"`
	HashedTelegramWebhookSecretToken string                         `json:"hashedTelegramWebhookSecretToken"`
	TelegramWebhookSecretToken       string                         `json:"telegramWebhookSecretToken"`
	GpuUsageEnabled                  bool                           `json:"gpuUsageEnabled"`
	RagEnabled                       bool                           `json:"ragEnabled"`
	LeaderElector                    *leader_election.LeaderElector `json:"-"`
	TelegramListener                 *telegram.OrgListener          `json:"-"`
}

type Group struct {
	Id                            int    `json:"id"`
	AccountId                     int    `json:"accountId"`
	OrgId                         int    `json:"orgId"`
	Name                          string `json:"name"`
	Acronym                       string `json:"acronym"`
	GroupUID                      string `json:"groupUid"`
	TelegramInvitationLink        string `json:"telegramInvitationLink"`
	TelegramChatID                string `json:"telegramChatID"`
	EmailNotificationChannelId    int    `json:"emailNotificationChannelId"`
	TelegramNotificationChannelId int    `json:"telegramNotificationChannelId"`
	IsOrgDefaultGroup             bool   `json:"isOrgDefaultGroup"`
	IsAdminGroup                  bool   `json:"isAdminGroup"`
	FloorNumber                   int    `json:"floorNumber"`
	FeatureIndex                  int    `json:"featureIndex"`
	LlmEnabled                    bool   `json:"llmEnabled"`
	GpuUsageEnabled               bool   `json:"gpuUsageEnabled"`
	RagEnabled                    bool   `json:"ragEnabled"`
	// ChatAttachmentsEnabled: the files attached to the chat of the group's digital twins may be sent to the
	// organization's LLM provider (off by default; see ChatAttachmentsAllowed)
	ChatAttachmentsEnabled bool `json:"chatAttachmentsEnabled"`
	// Timezone is the group's IANA time zone ("" not set: UTC), for the
	// AI agents' times when the user's own is not known.
	Timezone string `json:"timezone"`

	KvStore *nats_pkg.KVStore `json:"-"`
}

// GpuUsageAllowed is the platform's GPU policy: a pipeline may use a GPU
// only if the platform administrator enabled it for the organization AND
// the organization administrator enabled it for the group. Anything else
// (either flag off, or org/group unknown) means CPU.
func GpuUsageAllowed(org *Org, group *Group) bool {
	return org != nil && group != nil && org.GpuUsageEnabled && group.GpuUsageEnabled
}

// ChatAttachmentsAllowed: the files attached to a chat (photos of the phone, Telegram...) may be sent to the
// LLM provider only if the LLM is enabled for the organization and the group AND the group administrator
// allowed the attachments (photos of people or internal documents may have to stay in the platform).
func ChatAttachmentsAllowed(org *Org, group *Group) bool {
	return org != nil && group != nil && org.LlmEnabled && group.LlmEnabled && group.ChatAttachmentsEnabled
}

// RagAllowed is the knowledge bases' policy, like the GPU's: a group has
// one only if it is enabled for its organization (platform administrator)
// AND for the group (organization administrator). Off by default.
func RagAllowed(org *Org, group *Group) bool {
	return org != nil && group != nil && org.RagEnabled && group.RagEnabled
}

type Asset struct {
	Id          int     `json:"id"`
	OrgId       int     `json:"orgId"`
	GroupId     int     `json:"groupId"`
	AssetUid    string  `json:"assetUid"`
	Description string  `json:"description"`
	AssetType   string  `json:"assetType"`
	AssetTypeID int     `json:"assetTypeId"`
	Longitude   float64 `json:"longitude"`
	Latitude    float64 `json:"latitude"`
	// physical (a thing in a place) or conceptual (the frame of a content, without position): docs/grafo_assets.md §18
	Nature  string `json:"nature"`
	Created string `json:"created"`
	Updated string `json:"updated"`
}

type Topic struct {
	Id                   int            `json:"id"`
	OrgId                int            `json:"orgId"`
	GroupId              int            `json:"groupId"`
	GroupUid             string         `json:"groupUid"`
	TopicType            string         `json:"topicType"`
	TopicName            string         `json:"topicName"`
	Description          string         `json:"description"`
	TopicUid             string         `json:"topicUid"`
	NatsAccessControl    string         `json:"natsAccessControl"`
	MessageSchema        map[string]any `json:"messageSchema"`
	MessageSchemaVersion int            `json:"messageSchemaVersion"`
	Created              string         `json:"created"`
	Updated              string         `json:"updated"`
}

type AssetTopic struct {
	AssetId  int    `json:"assetId"`
	TopicId  int    `json:"topicId"`
	TopicRef string `json:"topicRef"`
}

type Sensor struct {
	Id           int    `json:"id"`
	OrgId        int    `json:"orgId"`
	GroupId      int    `json:"groupId"`
	GroupUid     string `json:"groupUid"`
	AssetId      int    `json:"assetId"`
	AssetUid     string `json:"assetUid"`
	SensorUid    string `json:"sensorUid"`
	SensorRef    string `json:"sensorRef"`
	SensorType   string `json:"sensorType"`
	SensorTypeId int    `json:"sensorTypeId"`
	TopicId      int    `json:"topicId"`
	TopicUid     string `json:"topicUid"`
	TopicRef     string `json:"topicRef"` // e.g. "dev2pdb_2"
	Description  string `json:"description"`
	// fields of the messages it measures: { "<field>": { "type", "label", "units" } }
	Measurements map[string]any `json:"measurements"`
	Created      string         `json:"created"`
	Updated      string         `json:"updated"`
}

type DigitalTwin struct {
	Id                    int    `json:"id"`
	GroupId               int    `json:"groupId"`
	AssetId               int    `json:"assetId"`
	OrgId                 int    `json:"orgId"`
	Scope                 string `json:"scope"`
	DigitalTwinUid        string `json:"digitalTwinUid"`
	Description           string `json:"description"`
	Type                  string `json:"type"`
	DashboardID           int    `json:"dashboardId"`
	MaxNumResFemFiles     int    `json:"maxNumResFemFiles"`
	ChatAssistantEnabled  bool   `json:"chatAssistantEnabled"`
	ChatAssistantLanguage string `json:"chatAssistantLanguage"`
	// Bilingual chat: the second language of the conversation ("none": not bilingual) and the language of the
	// spoken answers ("question": the language the question was asked in, "primary" or "secondary")
	ChatAssistantSecondLanguage string `json:"chatAssistantSecondLanguage"`
	ChatAssistantVoiceLanguage  string `json:"chatAssistantVoiceLanguage"`
	// chat channels: voice messages of the phone ("Mobile audio") and a Telegram chat ("": none)
	ChatMobileVoiceEnabled      bool           `json:"chatMobileVoiceEnabled"`
	ChatTelegramChatId          string         `json:"chatTelegramChatId"`
	DigitalTwinSimulationFormat map[string]any `json:"digitalTwinSimulationFormat"`
	DashboardURL                string         `json:"dashboardUrl"`
	SensorsRef                  []string       `json:"sensorsRef"`
	PipelineFileName            string         `json:"pipelineFileName"`
	PipelineFileLastModifDate   string         `json:"pipelineFileLastModifDate"`
	PipelineFileData            string         `json:"pipelineFileData"`
	PipelineRequiresGpu         bool           `json:"pipelineRequiresGpu"`
	Created                     string         `json:"created"`
	Updated                     string         `json:"updated"`

	KvStore                    *nats_pkg.KVStore
	Pipeline                   Pipeline
	PipelineStatusSubscription *SubscriptionGroup
}

type DigitalTwinTopic struct {
	DigitalTwinId int    `json:"digitalTwinId"`
	TopicId       int    `json:"topicId"`
	TopicRef      string `json:"topicRef"`
}

type DigitalTwinSensor struct {
	DigitalTwinId int `json:"digitalTwinId"`
	SensorId      int `json:"sensorId"`
}

type MLModel struct {
	Id          int    `json:"id"`
	OrgId       int    `json:"orgId"`
	GroupId     int    `json:"groupId"`
	MLModelUid  string `json:"mlModelUid"`
	Description string `json:"description"`
	FileName    string `json:"fileName"` // the model's .onnx file (ONNX Runtime)
	Created     string `json:"created"`
	Updated     string `json:"updated"`
}

type MlModelFolder struct {
	Path      string
	GroupId   int
	OrgId     int
	MlModelId int
}

type NotificationChannel struct {
	Id                int            `json:"id"`
	OrgId             int            `json:"orgId"`
	Name              string         `json:"name"`
	Type              string         `json:"type"`
	Settings          string         `json:"settings"`
	SecureSettings    string         `json:"secureSettings"`
	Created           string         `json:"created"`
	Updated           string         `json:"updated"`
	IsDefault         bool           `json:"isDefault"`
	Frequency         int            `json:"frequency"`
	SendReminder      bool           `json:"sendReminder"`
	DisableResolveMsg bool           `json:"disableResolveMessage"`
	Uid               string         `json:"uid"`
	ChannelType       string         `json:"channelType"`
	ChannelSettings   map[string]any `json:"channelSettings"`
}

type ParquetSchemaHistory struct {
	S3FolderRowID int       `json:"s3FolderRowId"`
	Schema        string    `json:"parquetSchema"`
	ValidFrom     time.Time `json:"validFrom"`
	ValidTo       time.Time `json:"validTo"`
	Version       int       `json:"version"`
	IsCurrent     bool      `json:"isCurrent"`
}

type AssetS3Folder struct {
	Id                int                    `json:"id"`
	OrgId             int                    `json:"orgId"`
	GroupId           int                    `json:"groupId"`
	GroupUid          string                 `json:"groupUid"`
	AssetId           int                    `json:"assetId"`
	AssetUid          string                 `json:"assetUid"`
	FolderName        string                 `json:"folderName"`
	ParquetSchema     map[string]any         `json:"parquetSchema"`
	LastS3Storage     string                 `json:"lastS3Storage"`
	ParquetFileCount  int                    `json:"parquetFileCount"`
	ParquetTotalBytes int64                  `json:"parquetTotalBytes"`
	Version           int                    `json:"version"`
	IsCurrent         bool                   `json:"isCurrent"`
	ValidFrom         string                 `json:"validFrom"`
	ValidTo           string                 `json:"validTo"`
	SchemaHistory     []ParquetSchemaHistory `json:"schemaHistory,omitempty"`
	Created           string                 `json:"created,omitempty"`
	Updated           string                 `json:"updated,omitempty"`
}

type ParquetField struct {
	Tag string `json:"Tag"`
}

type ParquetSchema struct {
	Tag    string         `json:"Tag"`
	Fields []ParquetField `json:"Fields"`
}

type ParquetFieldDef struct {
	Name        string `json:"name"`
	Type        string `json:"type"`
	Required    bool   `json:"required"`
	Unit        string `json:"unit,omitempty"`
	Description string `json:"description,omitempty"`
}

type SchemaDef struct {
	Fields []ParquetFieldDef `json:"fields"`
}

// class UpdateS3FolderParquetStatsDto {
// 	@IsNumber()
// 	public parquetFileCount: number;

// 	@IsNumber()
// 	public parquetTotalBytes: number;

// 	@IsString()
// 	public lastS3Storage: string;
// }

type S3FolderStats struct {
	ParquetFileCount  int       `json:"parquetFileCount"`
	ParquetTotalBytes int64     `json:"parquetTotalBytes"`
	LastS3Storage     time.Time `json:"lastS3Storage"` // timestamp of the most recent file
}

type NodeData struct {
	NodeUid    string         `json:"nodeUid"`
	Name       string         `json:"name"`
	Type       string         `json:"type"`
	Xpos       float64        `json:"x"`
	Ypos       float64        `json:"y"`
	Settings   map[string]any `json:"settings"`
	NumOutputs int            `json:"numOutputs"`
	Debug      string         `json:"debug"`
}

type Wire struct {
	WireUid         string `json:"wireUid"`
	Name            string `json:"name"`
	NodeIniUid      string `json:"nodeIniUid"`
	NodeEndUid      string `json:"nodeEndUid"`
	NiniOutputIndex int    `json:"niniOutputIndex"`

	Ctx        context.Context
	Cancel     context.CancelFunc
	BufferSize int
	Channel    chan Message
}

type WireData struct {
	NodeEndUid string `json:"nodeEndUid"`
}

type PipelineNode struct {
	NodeUid    string       `json:"nodeUid"`
	Name       string       `json:"name"`
	Type       string       `json:"type"`
	X          float64      `json:"x"`
	Y          float64      `json:"y"`
	NumOutputs int          `json:"numOutputs"`
	Settings   string       `json:"settings"`
	Debug      string       `json:"debug"`
	Wires      [][]WireData `json:"wires"`
}

type PipelineData struct {
	OrgId                  int    `json:"org_id"`
	OrgHash                string `json:"org_hash"`
	GroupId                int    `json:"group_id"`
	AssetId                int    `json:"asset_id"`
	DigitalTwinId          int    `json:"digital_twin_id"`
	DigitalTwinUid         string `json:"digital_twin_uid"`
	DigitalTwinDescription string `json:"digital_twin_description"`
	FileData               string `json:"file_data"`
	FileName               string `json:"file_name"`
	FileLastModifDate      string `json:"file_last_modif_date"`
	RequiresGpu            bool   `json:"requires_gpu"`
}

type PipelineLog struct {
	Level       string         `json:"level"`     // debug, error, warning, info
	Component   string         `json:"component"` // node, pipeline, digitalTwin
	Name        string         `json:"name"`
	Uid         string         `json:"uid"`
	Message     string         `json:"message"`
	Description string         `json:"description"`
	OutputIndex int            `json:"outputIndex"`
	Payload     map[string]any `json:"payload"`
	State       map[string]any `json:"state"`
}

// SlideModel is a slide of a digital twin's Viewer with a 3D model or FEM
// results (admin API digital_twin_slide_models). Each slide's model has
// its own files: digitalTwin_<id>/slides/<slideId>/gltfFile, femResJson,
// femResParquet.
// SlideModel is the 3D model of a slide (or of a frame of its canvas): its
// scene (gltfFile, "" if none), with the FEM results of the FEM objects in
// it, and, apart, the FEM models the viewer puts in it (femModels/<name>,
// written by fem.SaveToSlide), each with its FEM results.
type SlideModel struct {
	SlideId      string         `json:"slideId"`
	GltfFileName string         `json:"gltfFileName"`
	FemResults   int            `json:"femResults"`
	FemModels    []FemModelInfo `json:"femModels"`
}

// FemResultsSet is the Parquet FEM results of a model of a slide, for the AI
// agents: Model is the FEM model ("" the FEM objects of the scene), URI its
// s3:// folder and Version that of its manifest.json.
type FemResultsSet struct {
	Model   string
	URI     string
	Version string
}

// FemModelInfo is a FEM model of a slide.
type FemModelInfo struct {
	Name         string `json:"name"`
	GltfFileName string `json:"gltfFileName"`
	FemResults   int    `json:"femResults"`
}

type S3FolderFileInfo struct {
	FileName     string `json:"fileName"`
	LastModified string `json:"lastModified"`
	Size         int64  `json:"size"`
}

// ChatChart is an image sent with an AI agent's answer: a chart of a
// sensor's history, drawn by pipelines (agentdata).
type ChatChart struct {
	ID       string `json:"id"`
	Title    string `json:"title"`
	MimeType string `json:"mimeType"`
	Data     []byte `json:"data"` // base64 in JSON
}
