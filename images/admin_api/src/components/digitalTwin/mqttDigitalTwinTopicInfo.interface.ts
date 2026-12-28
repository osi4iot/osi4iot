import type { Id } from "../../types/id";
export default interface IMqttDigitalTwinTopicInfo {
	digitalTwinUid: string;
	topicId: Id;
	topicRef: string
	topicType: string
	groupHash: string;
	topicHash: string;
}