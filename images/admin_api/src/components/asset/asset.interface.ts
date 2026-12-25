export type AssetContext = "asset" | "group" | "organization";

// physical: a thing in a place, with its position; conceptual: the frame of a content (a topic of a course), without
// position (docs/grafo_assets.md §18)
export const ASSET_NATURES = ["physical", "conceptual"] as const;
export type AssetNature = (typeof ASSET_NATURES)[number];

export default interface IAsset {
	id?: number;
	orgId?: number;
	groupId: number;
	assetUid: string;
	description: string;
	assetType?: string;
	// its template; null: a custom asset, or its template was deleted
	assetTypeId: number | null;
	iconRadio: number;
	iconSizeFactor: number;
	// 0, 0 for a conceptual asset (stored empty)
	longitude: number;
	latitude: number;
	iconSvgString?: string;
	iconSvgFileName?: string;
	markerSvgString?: string;
	geolocationMode?: string;
	// where it is: a floor and, if it is in one, a space of its group (docs/lugares_y_espacios.md)
	floorId?: number | null;
	spaceId?: number | null;
	// asset: a real asset; group / organization: the virtual asset of a group's control room or of an
	// organization's overview (controlRoom.ts)
	context?: AssetContext;
	nature?: AssetNature;
	// the asset above it in the asset graph (null: a root asset; docs/grafo_assets.md)
	parentAssetId?: number | null;
	created?: string;
	updated?: string;
}
