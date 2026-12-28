import { IsId } from "../../utils/validators/isId";
import type { Id } from "../../types/id";
import { IsBoolean, IsNumber, IsOptional, IsString, MaxLength } from "class-validator";

class CreateFloorDto {
	@IsId()
	public buildingId: Id;

	@IsNumber()
	public floorNumber: number;

	@IsOptional()
	@IsString()
	@MaxLength(80)
	public name?: string;

	// what is in use may be left without its place (docs/lugares_y_espacios.md §6)
	@IsOptional()
	@IsBoolean()
	public confirm?: boolean;

	@IsString()
	public geoJsonData: string;

	public outerBounds?: number[][];

	@IsString()
	public floorFileName: string;

	@IsString()
	public floorFileLastModifDate: string;
}

export default CreateFloorDto;