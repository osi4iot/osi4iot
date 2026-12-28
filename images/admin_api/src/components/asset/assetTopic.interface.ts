import type { Id } from "../../types/id";
export default interface IAssetTopic {
	assetId: Id;
	topicId: Id;
	topicRef: string;
}