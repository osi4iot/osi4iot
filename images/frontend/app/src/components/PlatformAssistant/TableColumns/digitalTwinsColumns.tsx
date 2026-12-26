export interface IDigitalTwin {
    id: number;
    orgId: number;
    groupId: number;
    assetId: number;
    digitalTwinUid: string;
    description: string;
    type: string;
    dashboardId: string;
    gltfFileName: string;
    gltfFileLastModifDateString: string;
    femSimDataFileName: string;
    femSimDataFileLastModifDateString: string;
    maxNumResFemFiles: number;
    chatAssistantEnabled: boolean;
    chatAssistantLanguage: string;
    // chat bilingüe: segundo idioma ("none") y en qué idioma se leen las respuestas ("question" | "primary" | "secondary")
    chatAssistantSecondLanguage?: string;
    chatAssistantVoiceLanguage?: string;
    // canales del chat: notas de voz del móvil y un chat de Telegram ("": ninguno)
    chatMobileVoiceEnabled?: boolean;
    chatTelegramChatId?: string;
    digitalTwinSimulationFormat: string;
    // archivo del que se cargó el formato de simulación ("-": ninguno)
    digitalTwinSimulationFormatFileName?: string;
    digitalTwinSimulationFormatLastModifDate?: string;
    dashboardUrl: string;
    digitalTwinRef: string;
    sensorsRef: string[];
    numGltfFilesLocallyStored: number;
    numFemResFilesLocallyStored: number;
    pipelineFileName: string;
	pipelineFileLastModifDate: string;
    pipelineFileData: string;
    pipelineRequiresGpu: boolean;
    // the twin's own viewer settings ({lighting: {...}}), saved from the viewer by a group administrator
    viewerSettings?: Record<string, unknown>;
    // The knowledge base documents (file names) its AI agents may read.
    knowledgeDocuments?: string[];
}
