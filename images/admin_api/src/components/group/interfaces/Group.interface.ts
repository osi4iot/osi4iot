import type { Id } from "../../../types/id";
export default interface IGroup {
	id?: Id;
	orgId: Id;
	accountId?: Id;
	name: string;
	acronym: string;
	groupUid: string;
	telegramInvitationLink: string;
	telegramChatId: string;
	emailNotificationChannelId: Id;
	telegramNotificationChannelId: Id;
	isOrgDefaultGroup: boolean;
	isAdminGroup: boolean;
	outerBounds: number[][];
	floorNumber: number;
	featureIndex: number;
	mqttPassword?: string;
	mqttSalt?: string;
	natsAccessControl: string;
	llmEnabled: boolean;
	gpuUsageEnabled: boolean;
	ragEnabled?: boolean;
	cfdEnabled?: boolean; // the wind around buildings (jobs cfd_wind), off by default
	chatAttachmentsEnabled?: boolean; // chat attachments may go to the LLM provider (off by default)
	timezone?: string; // IANA name; "" not set (UTC)
	// the role of the user who asks in the group (lists of the groups it administers or edits)
	roleInGroup?: "Admin" | "Editor" | "Viewer";
}