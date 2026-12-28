import type { Id } from "../../types/id";
export default interface IDigitalTwin {
	id?: Id;
	orgId: Id;
	groupId: Id;
	assetId: Id;
	scope: string;
	digitalTwinUid: string;
	description: string;
	type: string;
	maxNumResFemFiles: number;
	chatAssistantEnabled: boolean;
	chatAssistantLanguage: string;
	// bilingual chat: the second language ("none") and the language of the spoken answers
	// ("question" | "primary" | "secondary")
	chatAssistantSecondLanguage?: string;
	chatAssistantVoiceLanguage?: string;
	// chat channels: voice messages from the "Mobile sensors" page and a Telegram chat ("": none)
	chatMobileVoiceEnabled?: boolean;
	chatTelegramChatId?: string;
	digitalTwinSimulationFormat: string;
	// the twin's own viewer settings ({lighting: {...}}), saved from the 3D viewer
	viewerSettings?: Record<string, unknown>;
	// The file the simulation format was loaded from ("-": none)
	digitalTwinSimulationFormatFileName?: string;
	digitalTwinSimulationFormatLastModifDate?: string;
	sensorsRef: string[];
	pipelineFileName: string;
	pipelineFileLastModifDate: string;
	pipelineFileData: string;
	pipelineRequiresGpu: boolean;
	// File names of the group's knowledge base its AI agents may read.
	knowledgeDocuments?: string[];
	created?: string;
	updated?: string;
}
