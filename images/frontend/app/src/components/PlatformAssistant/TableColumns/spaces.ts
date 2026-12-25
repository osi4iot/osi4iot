import { MultiPolygon, Polygon } from "geojson";

// A space of a floor (admin_api, building_spaces): a feature of its GeoJSON after the outline, with its name
export interface ISpace {
    id: number;
    spaceUid: string;
    floorId: number;
    buildingId: number;
    floorNumber: number;
    name: string;
    featureIndex: number;
    geometry: Polygon | MultiPolygon;
    outerBounds: number[][];
}
