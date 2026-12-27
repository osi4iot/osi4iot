export default interface IUser {
	id: number;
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