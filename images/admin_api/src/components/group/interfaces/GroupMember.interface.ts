import type { Id } from "../../../types/id";
import { RoleInGroupOption } from "./RoleInGroupOptions";

export default interface IGroupMember {
	groupId: Id;
	userId: Id;
	firstName: string;
	surname: string;
	email: string;
	roleInGroup: RoleInGroupOption;
}