import type { Id } from "../../types/id";
export default interface IDigitalTwinState {
	orgId: Id;
	groupId: Id;
	assetId: Id;
	digitalTwinId: Id;
	state: string;
}