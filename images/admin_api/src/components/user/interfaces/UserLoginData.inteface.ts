import type { Id } from "../../../types/id";
export default interface IUserLoginData {
	id: Id;
	login: string;
	email: string;
	passwordHash: string;
	isDisabled: boolean;
}
