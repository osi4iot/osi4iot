import { describe, expect, it } from "vitest";
import { findAssetType, findSensorType } from "./typeLookup";
import { IAsset } from "../TableColumns/assetsColumns";
import { IAssetType } from "../TableColumns/assetTypesColumns";
import { ISensor } from "../TableColumns/sensorsColumns";
import { ISensorType } from "../TableColumns/sensorTypesColumns";

const template = { id: 3, orgId: 1, type: "Truck", iconSvgString: "<svg new/>", markerSvgString: "<svg m2/>", geolocationMode: "dynamic" } as IAssetType;
const asset = { id: 9, orgId: 1, assetTypeId: 3, assetType: "Truck", iconSvgString: "<svg old/>", markerSvgString: "<svg m1/>", geolocationMode: "dynamic" } as IAsset;

describe("how an asset or a sensor is drawn (templates, stage G3a)", () => {
    it("draws an asset with its own copy, not with its template as it is now", () => {
        const look = findAssetType([template], asset);
        expect(look.iconSvgString).toBe("<svg old/>");
        expect(look.markerSvgString).toBe("<svg m1/>");
        expect(look.id).toBe(3);
    });

    it("draws an asset whose template was deleted", () => {
        const look = findAssetType([], { ...asset, assetTypeId: null });
        expect(look.type).toBe("Truck");
        expect(look.geolocationMode).toBe("dynamic");
        expect(look.iconSvgString).toBe("<svg old/>");
    });

    it("takes the template for what an older admin_api did not send", () => {
        const look = findAssetType([template], { ...asset, iconSvgString: undefined, markerSvgString: undefined });
        expect(look.iconSvgString).toBe("<svg new/>");
        expect(look.markerSvgString).toBe("<svg m2/>");
    });

    it("draws a sensor with its own icon, with or without its template", () => {
        const sensorTemplate = { id: 5, orgId: 1, type: "Thermometer", iconSvgString: "<svg t2/>" } as ISensorType;
        const sensor = { id: 1, orgId: 1, sensorTypeId: 5, sensorType: "Thermometer", iconSvgString: "<svg t1/>" } as ISensor;
        expect(findSensorType([sensorTemplate], sensor).iconSvgString).toBe("<svg t1/>");
        expect(findSensorType([], { ...sensor, sensorTypeId: null }).iconSvgString).toBe("<svg t1/>");
        expect(findSensorType([sensorTemplate], { ...sensor, iconSvgString: undefined }).iconSvgString).toBe("<svg t2/>");
    });
});
