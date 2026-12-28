import type { Id } from "../../types/id";
export default interface IFloor {
	id?: Id;
	buildingId: Id;
	buildingName?: string;
	floorNumber: number;
	// "Ground floor"; null: only its number
	name?: string | null;
	geoJsonData: string;
	outerBounds: number[][];
	floorFileName: string;
	floorFileLastModifDate: string;
	createdAtAge: string;
	updatedAtAge: string;
}