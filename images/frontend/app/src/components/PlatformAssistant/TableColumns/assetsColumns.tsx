export interface IAsset {
    id: number;
    orgId: number;
    groupId: number;
    assetUid: string;
    // the template it was made with (null: it was deleted; the asset keeps its copy)
    assetTypeId: number | null;
    description: string;
    // copied from its template (stage G3a): the name, icon, marker and geolocation mode
    assetType: string;
    iconSvgString?: string;
    markerSvgString?: string;
    iconRadio: number;
    iconSizeFactor: number;
    latitude: number;
    longitude: number;
    geolocationMode: string;
    // the floor and the space it is in (docs/lugares_y_espacios.md; null: none)
    floorId?: number | null;
    spaceId?: number | null;
    // asset: a real one; group / organization: the virtual asset of a control room (ControlRoomButton)
    context?: "asset" | "group" | "organization";
    // the asset above it in the asset graph (null: a root asset; docs/grafo_assets.md)
    parentAssetId?: number | null;
    // physical: a thing in a place; conceptual: the frame of a content (a topic of a course), without position (§18)
    nature?: AssetNature;
}

export type AssetNature = "physical" | "conceptual";

export const NATURE_OPTIONS = [
    { label: "Physical (a thing in a place)", value: "physical" },
    { label: "Conceptual (the frame of a content, without position)", value: "conceptual" },
];

export const isConceptualAsset = (asset: { nature?: string } | null | undefined): boolean => asset?.nature === "conceptual";
