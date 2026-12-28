import type { Id } from "../../types/id";
export default interface IMqttTopicInfo {
	topicId: Id;
	topicType: string;
	groupHash: string;
	topicHash: string;
}