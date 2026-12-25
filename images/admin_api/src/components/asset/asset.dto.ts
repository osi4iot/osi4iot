import { Type } from "class-transformer";
import { IsArray, IsBoolean, IsIn, IsNumber, IsOptional, IsString, MaxLength, ValidateNested } from "class-validator";
import CreateAssetTopicsRefDto from "./createAssetTopicsRef.dto";
import CreateAssetSensorsRefDto from "./createAssetSensorsRef.dto";

class CreateAssetDto {
	// its template; null: a custom asset, with its own icon
	@IsOptional()
	@IsNumber()
	public assetTypeId?: number | null;

	// The floor and the space it is in, of its group (docs/lugares_y_espacios.md); without them, those its position is in
	@IsOptional()
	@IsNumber()
	public floorId?: number | null;

	@IsOptional()
	@IsNumber()
	public spaceId?: number | null;

	// Without a template (assetTypeId null; docs/grafo_assets.md §23): its own icon, and whether it moves (dynamic, with a
	// marker on the map made from the icon) or not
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

	// its topics and sensors; left out (the asset graph, stage G4b): those of its template's structure, or none (they
	// are added in the graph)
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

	// the devices of its template (stage G3b): [{ name, topicsRef: [...] }], each with some of its device topics
	@IsOptional()
	@IsArray()
	public devices?: unknown[];

	// a digital twin with its template's viewer data, when the template has one (stage G3c); default true
	@IsOptional()
	@IsBoolean()
	public withTwin?: boolean;

	// the folders and subassets of its template, when it has them (stage G3e); default true
	@IsOptional()
	@IsBoolean()
	public withSubtree?: boolean;

}

export default CreateAssetDto;