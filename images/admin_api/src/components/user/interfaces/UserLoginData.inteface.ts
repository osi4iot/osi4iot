export default interface IUserLoginData {
	id: number;
	login: string;
	email: string;
	passwordHash: string;
	isDisabled: boolean;
}
