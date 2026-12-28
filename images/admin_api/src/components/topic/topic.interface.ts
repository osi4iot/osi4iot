import type { Id } from "../../types/id";
export default interface ITopic {
	id?: Id;
	orgId: Id;
	groupId: Id;
	groupUid: string;
	topicType: string;
	topicName: string;
	description: string;
	topicUid: string;
	natsAccessControl: string;
	// JSON schema of its messages (see messageSchema.ts) and its version
	messageSchema: string | Record<string, unknown>;
	messageSchemaVersion?: number;
	created?: string;
	updated?: string;
}