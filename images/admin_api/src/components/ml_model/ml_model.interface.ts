import type { Id } from "../../types/id";
export default interface IMLModel {
	id?: Id;
	orgId?: Id;
	groupId: Id;
	mlModelUid: string;
	description: string;
	created?: string;
	updated?: string;
}