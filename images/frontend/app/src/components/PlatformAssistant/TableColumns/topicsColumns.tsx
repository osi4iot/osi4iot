export interface ITopic {
    id: number;
    orgId: number;
    groupId: number;
    topicType: string;
    description: string;
    topicUid: string;
    mqttAccessControl: string;
    messageSchema: string;
    messageSchemaVersion: number;
}

export interface IMobileTopic {
	id: number;
	orgAcronym: string;
	groupAcronym: string;
    assetDescription: string;
    sensorType: string;
	sensorDescription: string;
	groupUid: string;
	assetUid: string;
	topicUid: string;
	// Mobile audio: el tópico (MQTT, sim2state) del chat del gemelo digital del activo, si toma notas de voz
	chatMqttTopic?: string | null;
}
