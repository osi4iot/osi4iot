import type { Id } from "../../types/id";
export default interface IRefreshToken {
	id: Id;
	userId: Id;
	userName?: string;
	token: string;
	createdAtAge: string;
	updatedAtAge: string;
}