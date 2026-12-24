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
	// the topics, sensors and devices its assets get (stage G3b): JSON on input, an object as read
	structure?: unknown;
	created?: string;
	updated?: string;
}