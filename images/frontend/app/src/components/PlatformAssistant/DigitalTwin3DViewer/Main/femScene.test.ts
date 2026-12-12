import { describe, expect, it } from "vitest";
import * as THREE from "three";
import type { ObjectMap } from "../../../../tools/loadAndParseGltfFile";
import { composeFemScene, femOverlayObjects, femPlacementMatrix, femPlacementOf, hasSceneFemObjects, placeFemModels, syncFemWireframes, turnedAxes } from "./femScene";
import { sanitizeFemPlacement, sanitizeFemPlacements } from "../Workspace/workspaceLayout";
import { femObjectsBySource, femSourcesOf, keepsSceneFem, mainFemSource } from "./femModels";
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
        const out = composeFemScene(scene, [{ name: "fem", map: fem }]);
        expect(out.scene.children.map((o) => o.name)).toEqual(["building", "oldFem", "beam", "building"]);
        expect(out.scene.children[1].userData.type).toBe("generic");
        expect(hasSceneFemObjects(out)).toBe(true);
        expect(out.scene.children.filter((o) => o.userData.type === "femObject").map((o) => o.name)).toEqual(["beam", "building"]);
        expect(femOverlayObjects(out)).toHaveLength(2);
        // the names of the FEM model do not take the place of those of the scene
        expect(out.nodes.building).toBe(scene.scene.children[0]);
        expect(out.nodes["building#fem"]).toBe(out.scene.children[3]);
        expect(out.scene.children[2].userData.femModel).toBe("fem");
        expect(Object.keys(out.materials)).toHaveLength(4);
    });

    it("alone, without a scene", () => {
        const out = composeFemScene(null, [{ name: "fem", map: modelOf(mesh("beam", "femObject")) }]);
        expect(out.scene.children.map((o) => o.name)).toEqual(["beam"]);
        expect(hasSceneFemObjects(out)).toBe(false);
    });

    it("goes where the placement says, keeping its own transform, and its wireframe follows it", () => {
        const beam = mesh("beam", "femObject");
        beam.position.set(1, 0, 0);
        const out = composeFemScene(modelOf(mesh("building")), [{ name: "fem", map: modelOf(beam) }]);
        const placement = { position: [10, 0, -5] as [number, number, number], rotation: [0, 90, 0] as [number, number, number], scale: 2 };
        expect(placeFemModels(out, () => placement)).toBe(true);
        // (1,0,0) scaled by 2, turned 90° about y: (0,0,-2), moved: (10,0,-7)
        expect(beam.position.x).toBeCloseTo(10);
        expect(beam.position.z).toBeCloseTo(-7);
        expect(beam.scale.x).toBeCloseTo(2);
        // idempotent
        expect(placeFemModels(out, () => placement)).toBe(false);
        // back where the FEM model has it
        placeFemModels(out, () => undefined);
        expect(beam.position.toArray()).toEqual([1, 0, 0]);
        // the scene does not move
        expect(out.scene.children[0].position.toArray()).toEqual([0, 0, 0]);

        const wire = new THREE.Object3D();
        placeFemModels(out, () => placement);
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
        const femModel = (name: string, date = "d1", femResults = 1) => ({ name, gltfFileName: `${name}.glb`, gltfFileDate: date, gltfFileSize: 1, femResults });
        const fem = { gltfFileName: "", gltfFileDate: "", gltfFileSize: 0, femResults: 0, femModels: [femModel("fem")] };
        expect(hasSlideModel(fem)).toBe(true);
        expect(hasSlideModel({ gltfFileName: "", gltfFileDate: "", gltfFileSize: 0, femResults: 0 })).toBe(false);
        const scene = { gltfFileName: "plant.glb", gltfFileDate: "d0", gltfFileSize: 1, femResults: 0 };
        expect(slideModelKey("s1", scene)).toBe("s1|plant.glb|d0");
        expect(slideModelKey("s1", { ...scene, femModels: [femModel("fem", "d1")] })).not.toBe(
            slideModelKey("s1", { ...scene, femModels: [femModel("fem", "d2")] }),
        );
        expect(slideModelKey("s1", { ...scene, femModels: [femModel("fem")] })).not.toBe(
            slideModelKey("s1", { ...scene, femModels: [femModel("fem"), femModel("seccion_A")] }),
        );
    });
});

describe("several FEM models in a slide", () => {
    const femModel = (name: string, femResults = 1) => ({ name, gltfFileName: `${name}.glb`, gltfFileDate: "d", gltfFileSize: 1, femResults });
    const scene = { gltfFileName: "plant.glb", gltfFileDate: "d0", gltfFileSize: 1, femResults: 0 };

    it("the main one is the first: the scene's FEM objects only with no FEM model, or with results of their own", () => {
        expect(femSourcesOf(scene)).toEqual([""]);
        expect(mainFemSource(scene)).toBe("");
        const two = { ...scene, femModels: [femModel("fem"), femModel("seccion_A")] };
        expect(keepsSceneFem(two)).toBe(false);
        expect(femSourcesOf(two)).toEqual(["fem", "seccion_A"]);
        expect(mainFemSource(two)).toBe("fem");
        expect(femSourcesOf({ ...two, femResults: 2 })).toEqual(["", "fem", "seccion_A"]);
        // a FEM model without a file yet (only results) is not drawn
        expect(femSourcesOf({ ...scene, femModels: [{ ...femModel("fem"), gltfFileName: "" }] })).toEqual([""]);
    });

    it("each one keeps its objects apart, and goes where its own placement says", () => {
        const portico = mesh("portico", "femObject");
        const seccion = mesh("seccion", "femObject");
        const out = composeFemScene(modelOf(mesh("building")), [
            { name: "fem", map: modelOf(portico) },
            { name: "seccion_A", map: modelOf(seccion) },
        ]);
        expect(femOverlayObjects(out, "seccion_A")).toEqual([seccion]);
        expect(femOverlayObjects(out)).toHaveLength(2);
        const bySource = femObjectsBySource([{ node: portico }, { node: seccion }]);
        expect([...bySource.entries()]).toEqual([
            ["fem", [0]],
            ["seccion_A", [1]],
        ]);
        placeFemModels(out, (name) => (name === "seccion_A" ? { position: [5, 0, 0], rotation: [0, 0, 0], scale: 1 } : undefined));
        expect(seccion.position.x).toBeCloseTo(5);
        expect(portico.position.x).toBeCloseTo(0);
    });

    it("the axes turn with the FEM model in the scene", () => {
        const axes = [[1, 0, 0], [0, 0, -1], [0, 1, 0]];
        const placed = (rotation: [number, number, number]) => turnedAxes(axes, { position: [5, 0, 0], rotation, scale: 2 });
        expect(placed([0, 0, 0])).toBe(axes);
        const [x, , z] = placed([0, 90, 0])!;
        x.forEach((v, i) => expect(v).toBeCloseTo([0, 0, -1][i]));
        z.forEach((v, i) => expect(v).toBeCloseTo([0, 1, 0][i]));
        expect(turnedAxes(null, undefined)).toBeNull();
    });

    it("the scene keeps its FEM objects as those of the Scene FEM when it has results", () => {
        const old = mesh("oldFem", "femObject");
        const out = composeFemScene(modelOf(old), [{ name: "fem", map: modelOf(mesh("beam", "femObject")) }], true);
        expect(old.userData.type).toBe("femObject");
        expect(old.userData.femModel).toBe("");
        expect(hasSceneFemObjects(out)).toBe(true);
    });

    it("the placements of the layout, by FEM model; femPlacement of before is that of fem", () => {
        const p = { position: [1, 2, 3], rotation: [0, 90, 0], scale: 2 };
        expect(sanitizeFemPlacements({ fem: p, "a b": p, seccion_A: { scale: 0 } })).toEqual({ fem: p });
        expect(sanitizeFemPlacements(undefined, p)).toEqual({ fem: p });
        expect(sanitizeFemPlacements({}, p)).toBeUndefined();
    });
});
