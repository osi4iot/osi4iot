import type { Id } from "../../types/id";
export default interface IBuiliding {
	id?: Id;
	accountId?: Id;
	// a building, or a land: with only the floor 0, the ground (docs/lugares_y_espacios.md)
	kind?: "building" | "land";
	name: string;
	longitude: number;
	latitude: number;
	geoJsonData: string;
	outerBounds: number[][];
	address: string;
	city: string;
	zipCode: string;
	state: string;
	country: string;
	buildingFileName: string;
	buildingFileLastModifDate: string;
	createdAtAge: string;
	updatedAtAge: string;
}