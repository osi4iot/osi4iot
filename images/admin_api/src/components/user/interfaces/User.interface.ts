import type { Id } from "../../../types/id";
export default interface IUser {
	id: Id;
	name: string;
	firstName: string;
	surname: string;
	email: string;
	login: string;
	isPlatformAdmin: boolean;
	isDisabled: boolean;
	lastSeenAt: string;
	lastSeenAtAge: string;
	timezone?: string; // IANA name; "" not set (the browser's)
	accesTokenExpirationDate?: number;
}