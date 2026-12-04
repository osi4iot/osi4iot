import { describe, expect, it } from "vitest";
import * as THREE from "three";
import type { ObjectMap } from "../../../../tools/loadAndParseGltfFile";
import { composeFemScene, femOverlayObjects, femPlacementMatrix, femPlacementOf, placeFemModel, syncFemWireframes } from "./femScene";
import { sanitizeFemPlacement } from "../Workspace/workspaceLayout";
import { hasSlideModel, slideModelKey } from "./slideModel";

const mesh = (name: string, type?: string) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ name: `${name}_mat` }));
    m.name = name;
    if (type) m.userData.type = type;
    return m;
};

const modelOf = (...objects: THREE.Object3D[]): ObjectMap => {
    const scene = new THREE.Group();
    const nodes: Record<string, THREE.Object3D> = {};
    const materials: Record<string, THREE.Material> = {};
    for (const obj of objects) {
        scene.add(obj);
        nodes[obj.name] = obj;
        const material = (obj as THREE.Mesh).material as THREE.Material | undefined;
        if (material) materials[material.name] = material;
    }
    return { nodes, materials, animations: [], scene } as unknown as ObjectMap;
};

describe("the FEM model over the scene", () => {
    it("is put at the top level of the scene, whose own FEM objects become generic ones", () => {
        const scene = modelOf(mesh("building"), mesh("oldFem", "femObject"));
        const beam = mesh("beam", "femObject");
        const fem = modelOf(beam, mesh("building", "femObject"));
        const out = composeFemScene(scene, fem);
        expect(out.scene.children.map((o) => o.name)).toEqual(["building", "oldFem", "beam", "building"]);
        expect(out.scene.children[1].userData.type).toBe("generic");
        expect(out.scene.children.filter((o) => o.userData.type === "femObject").map((o) => o.name)).toEqual(["beam", "building"]);
        expect(femOverlayObjects(out)).toHaveLength(2);
        // the names of the FEM model do not take the place of those of the scene
        expect(out.nodes.building).toBe(scene.scene.children[0]);
        expect(out.nodes["building#fem"]).toBe(out.scene.children[3]);
        expect(Object.keys(out.materials)).toHaveLength(4);
    });

    it("alone, without a scene", () => {
        const out = composeFemScene(null, modelOf(mesh("beam", "femObject")));
        expect(out.scene.children.map((o) => o.name)).toEqual(["beam"]);
    });

    it("goes where the placement says, keeping its own transform, and its wireframe follows it", () => {
        const beam = mesh("beam", "femObject");
        beam.position.set(1, 0, 0);
        const out = composeFemScene(modelOf(mesh("building")), modelOf(beam));
        const placement = { position: [10, 0, -5] as [number, number, number], rotation: [0, 90, 0] as [number, number, number], scale: 2 };
        expect(placeFemModel(out, placement)).toBe(true);
        // (1,0,0) scaled by 2, turned 90° about y: (0,0,-2), moved: (10,0,-7)
        expect(beam.position.x).toBeCloseTo(10);
        expect(beam.position.z).toBeCloseTo(-7);
        expect(beam.scale.x).toBeCloseTo(2);
        // idempotent
        expect(placeFemModel(out, placement)).toBe(false);
        // back where the FEM model has it
        placeFemModel(out, undefined);
        expect(beam.position.toArray()).toEqual([1, 0, 0]);
        // the scene does not move
        expect(out.scene.children[0].position.toArray()).toEqual([0, 0, 0]);

        const wire = new THREE.Object3D();
        placeFemModel(out, placement);
        syncFemWireframes([{ node: beam, wireFrameMesh: wire }]);
        expect(wire.position.z).toBeCloseTo(-7);
        expect(wire.quaternion.equals(beam.quaternion)).toBe(true);
    });

    it("a placement and its matrix", () => {
        const placement = { position: [1.5, -2, 3] as [number, number, number], rotation: [10, -20, 30] as [number, number, number], scale: 0.5 };
        expect(femPlacementOf(femPlacementMatrix(placement))).toEqual(placement);
    });

    it("a placement of the layout is checked", () => {
        expect(sanitizeFemPlacement({ position: [1, 2, 3], rotation: [0, 90, 0], scale: 2 })).toEqual({ position: [1, 2, 3], rotation: [0, 90, 0], scale: 2 });
        expect(sanitizeFemPlacement({ position: [1, 2], rotation: [0, 0, 0], scale: 1 })).toBeUndefined();
        expect(sanitizeFemPlacement({ position: [0, 0, 0], rotation: [0, 400, 0], scale: 1 })).toBeUndefined();
        expect(sanitizeFemPlacement({ position: [0, 0, 0], rotation: [0, 0, 0], scale: 0 })).toBeUndefined();
        expect(sanitizeFemPlacement({ position: [0, "1", 0], rotation: [0, 0, 0], scale: 1 })).toBeUndefined();
        expect(sanitizeFemPlacement(null)).toBeUndefined();
    });

    it("a slide with a FEM model alone has a model, and a new FEM model is another one", () => {
        const fem = { gltfFileName: "", gltfFileDate: "", gltfFileSize: 0, femGltfFileName: "fem_0123456789abcdef.glb", femGltfFileDate: "d1", femResults: 1 };
        expect(hasSlideModel(fem)).toBe(true);
        expect(hasSlideModel({ gltfFileName: "", gltfFileDate: "", gltfFileSize: 0, femResults: 0 })).toBe(false);
        const scene = { gltfFileName: "plant.glb", gltfFileDate: "d0", gltfFileSize: 1, femResults: 0 };
        expect(slideModelKey("s1", scene)).toBe("s1|plant.glb|d0");
        expect(slideModelKey("s1", { ...scene, femGltfFileName: "a.glb", femGltfFileDate: "d1" })).not.toBe(
            slideModelKey("s1", { ...scene, femGltfFileName: "a.glb", femGltfFileDate: "d2" }),
        );
    });
});
