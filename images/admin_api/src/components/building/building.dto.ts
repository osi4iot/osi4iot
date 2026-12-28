import { IsId } from "../../utils/validators/isId";
import type { Id } from "../../types/id";
import { IsBoolean, IsIn, IsNumber, IsOptional, IsString } from "class-validator";

class CreateBuildingDto {
	// the account it is of, only when it is made (by default, the main one)
	@IsOptional()
	@IsId()
	public accountId?: Id;

	@IsString()
	public name: string;

	@IsOptional()
	@IsIn(["building", "land"])
	public kind?: "building" | "land";

	// what is in use may be left without its place (docs/lugares_y_espacios.md §6)
	@IsOptional()
	@IsBoolean()
	public confirm?: boolean;

	@IsNumber()
	public longitude: number;

	@IsNumber()
	public latitude: number;

	@IsString()
	public address: string;

	@IsString()
	public city: string;

	@IsString()
	public zipCode: string;

	@IsString()
	public state: string;

	@IsString()
	public country: string;

	// its outline, or the whole site with its floors and spaces
	@IsString()
	public geoJsonData: string;

	public outerBounds?: number[][];

	@IsString()
	public buildingFileName: string;

	@IsString()
	public buildingFileLastModifDate: string;
}

export default CreateBuildingDto;