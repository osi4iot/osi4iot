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
	// a template of the platform, of every organization (org_id NULL, stage G3d)
	isPlatform?: boolean;
	assetStateFormat: string;
	// physical or conceptual: what the assets made with this template are by default
	nature?: string;
	// the topics, sensors and devices its assets get (stage G3b): JSON on input, an object as read
	structure?: unknown;
	// its digital twin's viewer data, summarized (stage G3c): null when it has none
	twinSummary?: { files: number; savedFrom: string; savedAt: string; description: string; slides: number; complete?: boolean } | null;
	created?: string;
	updated?: string;
}