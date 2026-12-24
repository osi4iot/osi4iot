import { IAsset } from "../TableColumns/assetsColumns";
import { IAssetType } from "../TableColumns/assetTypesColumns";
import { ISensor } from "../TableColumns/sensorsColumns";
import { ISensorType } from "../TableColumns/sensorTypesColumns";

// How a sensor or an asset is drawn. The types are the templates (asset graph, stage G3a): an asset or a sensor
// keeps a copy of its template's name, icon, marker and geolocation mode, and is independent from then on (its
// template may have changed or been deleted). So its own copy first; the template by id only for what an older
// admin_api did not send. Not by the type's name: names are per organization.

export const findSensorType = (sensorTypes: ISensorType[], sensor: ISensor): ISensorType => {
    const template = sensorTypes.find((sensorType) => sensorType.id === sensor.sensorTypeId);
    return {
        ...(template ?? ({ id: 0, orgId: sensor.orgId, sensorTypeUid: "", iconSvgFileName: "", isPredefined: false } as unknown as ISensorType)),
        type: sensor.sensorType ?? template?.type ?? "",
        iconSvgString: sensor.iconSvgString || template?.iconSvgString || "",
    };
};

export const findAssetType = (assetTypes: IAssetType[], asset: IAsset): IAssetType => {
    const template = assetTypes.find((assetType) => assetType.id === asset.assetTypeId);
    return {
        ...(template ?? ({ id: 0, orgId: asset.orgId, assetTypeUid: "", iconSvgFileName: "", markerSvgFileName: "", isPredefined: false, assetStateFormat: "{}" } as unknown as IAssetType)),
        type: asset.assetType ?? template?.type ?? "",
        iconSvgString: asset.iconSvgString ?? template?.iconSvgString ?? "",
        markerSvgString: asset.markerSvgString ?? template?.markerSvgString ?? "",
        geolocationMode: asset.geolocationMode ?? template?.geolocationMode ?? "static",
    };
};
