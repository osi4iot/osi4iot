export default interface IAssetType {
	id?: number;
	orgId?: number;
	assetTypeUid: string;
	type: string;
	iconSvgFileName: string;
	iconSvgString: string;
	geolocationMode: string;
	markerSvgFileName: string;
	markerSvgString: string;
	isPredefined: boolean;
	assetStateFormat: string;
	// physical or conceptual: what the assets made with this template are by default
	nature?: string;
	created?: string;
	updated?: string;
}