import { IsId } from "../../utils/validators/isId";
import type { Id } from "../../types/id";
import { Type } from "class-transformer";
import { IsArray, IsIn, IsNumber, IsObject, IsOptional, IsString, MaxLength, ValidateNested } from "class-validator";
import CreateAssetTopicsRefDto from "./createAssetTopicsRef.dto";
import CreateAssetSensorsRefDto from "./createAssetSensorsRef.dto";

class CreateAssetDto {
	// what it is, only a name: admin_api gives it (that of its file, a control room…), not the body of a request
	assetType?: string;
	markerSvgString?: string;

	// The floor and the space it is in, of its group (docs/lugares_y_espacios.md); without them, those its position is in
	@IsOptional()
	@IsId()
	public floorId?: Id | null;

	@IsOptional()
	@IsId()
	public spaceId?: Id | null;

	// Its icon, and whether it moves (dynamic, with a marker on the map made from the icon) or not
	@IsOptional()
	@IsString()
	public iconSvgString?: string;

	@IsOptional()
	@IsString()
	@MaxLength(100)
	public iconSvgFileName?: string;

	@IsOptional()
	@IsIn(["static", "dynamic"])
	public geolocationMode?: string;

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

	// its topics and sensors; left out: those of its file, or none (they are added in the graph)
	@IsOptional()
	@ValidateNested({ each: true })
	@Type(() => CreateAssetTopicsRefDto)
	public topicsRef?: CreateAssetTopicsRefDto[];

	@IsOptional()
	@ValidateNested({ each: true })
	@Type(() => CreateAssetSensorsRefDto)
	public sensorsRef?: CreateAssetSensorsRefDto[];

	// where it goes in the asset graph (stage G4b): a folder or an asset of the group (a subasset); null or left
	// out: at the top
	@IsOptional()
	@IsString()
	public parentNodeUid?: string | null;

	// its devices: [{ name, topicsRef: [...] }], each with some of its device topics
	@IsOptional()
	@IsArray()
	public devices?: unknown[];

	// the asset.json of the file of an asset (assetFile/assetFile.ts): a root asset with the topics, sensors, devices,
	// folders, subassets and digital twin of the file. The files of the twin come after
	@IsOptional()
	@IsObject()
	public file?: Record<string, unknown>;
}

export default CreateAssetDto;