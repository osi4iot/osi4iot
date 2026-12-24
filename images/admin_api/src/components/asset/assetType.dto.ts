import { IsBoolean, IsIn, IsOptional, IsString } from "class-validator";

class CreateAssetTypeDto {
	orgId: number;

	@IsString()
	public type: string;

	@IsString()
	public iconSvgFileName: string;

	@IsString()
	public iconSvgString: string;

	@IsString()
	public geolocationMode: string;

	@IsString()
	public markerSvgFileName: string;

	@IsString()
	public markerSvgString: string;

	@IsString()
	public assetStateFormat: string;

	// the nature of the assets made with the template (docs/grafo_assets.md §18); default physical
	@IsOptional()
	@IsIn(["physical", "conceptual"])
	public nature?: string;

	// on an edit: copy the template again to the assets made with it (stage G3a)
	@IsOptional()
	@IsBoolean()
	public applyToExisting?: boolean;

	// the topics, sensors and devices of an asset made with it, as JSON (stage G3b, template/templateStructure.ts)
	@IsOptional()
	@IsString()
	public structure?: string;

	// on an edit: the template no longer gives a digital twin (stage G3c)
	@IsOptional()
	@IsBoolean()
	public removeTwin?: boolean;

	isPredefined: boolean;
}

export default CreateAssetTypeDto;