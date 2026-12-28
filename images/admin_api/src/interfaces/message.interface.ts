import type { Id } from "../types/id";
export default interface IMessage {
	id?: Id;
	userId?: Id;
	orgId?: Id;
	message: string;
}
