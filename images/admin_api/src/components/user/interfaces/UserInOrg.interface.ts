import type { Id } from "../../../types/id";
export default interface IUserInOrg {
	orgId: Id;
	userId: Id;
	firstName: string;
	surname: string;
	login: string;
	email: string;
	roleInOrg: string;
	isPlatformAdmin?: boolean;
	isDisabled: boolean;
	lastSeenAt: string;
	lastSeenAtAge: string;
}