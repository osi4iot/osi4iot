// A new model (e.g. a scene saved from Blender with other object names): its objects come a moment before their
// state and options, which are kept by name. The lists draw nothing for them meanwhile, instead of stopping the viewer.
import { render } from "@testing-library/react";
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import Assets from "./Assets";
import GenericObjects from "./GenericObjects";
import Sensors from "./Sensors";

const obj = (name: string) => {
    const node = new THREE.Mesh();
    node.name = name;
    return { node, collectionName: "General" } as any;
};

describe("the objects of a new model before their state", () => {
    it("are not drawn, and the viewer does not stop", () => {
        const common = { genericObjectsOpacity: 1, genericObjectsShowDeepObjects: false, highlightAllGenericObjects: false, hideAllGenericObjects: false };
        const { container } = render(
            <>
                <GenericObjects {...common} genericObjects={[obj("Cubo_Azul")]} genericObjectsState={{}} genericObjectsVisibilityState={{}} />
                <Assets {...({ assetObjects: [obj("Bomba")], assetsOpacity: 1, highlightAllAssets: false, hideAllAssets: false, assetsState: {}, assetsVisibilityState: {} } as any)} />
                <Sensors
                    {...({
                        sensorObjects: [obj("T1")],
                        sensorsOpacity: 1,
                        highlightAllSensors: false,
                        showAllSensorsMarker: false,
                        hideAllSensors: false,
                        sensorsState: {},
                        sensorsVisibilityState: {},
                        updateSensorStateString: () => undefined,
                        sensorsDashboards: [],
                        openDashboardTab: () => undefined,
                    } as any)}
                />
            </>,
        );
        expect(container.innerHTML).toBe("");
    });
});
