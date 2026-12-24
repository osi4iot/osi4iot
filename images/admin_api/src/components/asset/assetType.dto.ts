import { IsIn, IsOptional, IsString } from "class-validator";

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

	isPredefined: boolean;
}

export default CreateAssetTypeDto;