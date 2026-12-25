import { FeatureCollection } from 'geojson';

export interface IFloor {
    id: number;
    buildingId: number;
    buildingName: number;
    floorNumber: number;
    // "Ground floor"; null: only its number
    name: string | null;
    geoJsonData: FeatureCollection;
    floorFileName: string;
    floorFileLastModifDate: string;
    outerBounds: number[][];
    createdAtAge: string;
    updatedAtAge: string;
}
