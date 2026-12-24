import { Type } from "class-transformer";
import { IsArray, IsIn, IsNumber, IsOptional, IsString, ValidateNested } from "class-validator";
import CreateAssetTopicsRefDto from "./createAssetTopicsRef.dto";
import CreateAssetSensorsRefDto from "./createAssetSensorsRef.dto";

class CreateAssetDto {
	@IsNumber()
	public assetTypeId: number;

	@IsString()
	public description: string;

	@IsNumber()
	public iconRadio: number;

	@IsNumber()
	public iconSizeFactor: number

	@IsNumber()
	public longitude: number;

	@IsNumber()
	public latitude: number;

	// physical (by default) or conceptual: without position (docs/grafo_assets.md §18)
	@IsOptional()
	@IsIn(["physical", "conceptual"])
	public nature?: "physical" | "conceptual";

	@ValidateNested({ each: true })
	@Type(() => CreateAssetTopicsRefDto)
	public topicsRef: CreateAssetTopicsRefDto[];

	@ValidateNested({ each: true })
	@Type(() => CreateAssetSensorsRefDto)
	public sensorsRef: CreateAssetSensorsRefDto[];

	// the devices of its template (stage G3b): [{ name, topicsRef: [...] }], each with some of its device topics
	@IsOptional()
	@IsArray()
	public devices?: unknown[];

}

export default CreateAssetDto;