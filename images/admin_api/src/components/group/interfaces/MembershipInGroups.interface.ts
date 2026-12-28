import type { Id } from "../../../types/id";
import { RoleInGroupOption } from "./RoleInGroupOptions";

export default interface IMembershipInGroups {
	groupId: Id;
	orgId: Id;
	name: string;
	acronym: string;
	telegramInvitationLink: string;
	telegramChatId: string;
	roleInGroup:  RoleInGroupOption;
}