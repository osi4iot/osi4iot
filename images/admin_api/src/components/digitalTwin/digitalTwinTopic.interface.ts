import type { Id } from "../../types/id";
export default interface IDigitalTwinTopic {
	digitalTwinId: Id;
	topicId: Id;
	topicRef: string;
}