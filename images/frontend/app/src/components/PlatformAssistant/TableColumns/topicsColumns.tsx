export interface ITopic {
    id: Id;
    orgId: Id;
    groupId: Id;
    topicType: string;
    description: string;
    topicUid: string;
    natsAccessControl: string;
    messageSchema: string;
    messageSchemaVersion: number;
}

export interface IMobileTopic {
	id: Id;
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
