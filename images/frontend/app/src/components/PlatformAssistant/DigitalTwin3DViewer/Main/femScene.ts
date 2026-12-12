// A slide's 3D model can be a scene (gltfFile) with FEM models over it (femModels/<name>: what fem.ToViewer gives, or
// a .glb loaded by hand), each a file of its own (admin_api slideModels.ts, femModels.ts). The viewer puts the FEM
// models' objects in the scene as objects of its top level, each model where the 3D Model panel says (femPlacements):
// so a FEM model can be saved again (fem.SaveToSlide) without touching the scene, and moved in it without saving it
// again. Each FEM model has its own results.
import * as THREE from "three";
import type { ObjectMap } from "../../../../tools/loadAndParseGltfFile";
import { DEFAULT_FEM_PLACEMENT, type FemPlacement } from "../Workspace/workspaceLayout";
import { SCENE_FEM } from "./femModels";

interface FemOverlayData {
    // the FEM models' objects put in the scene, by FEM model (the scene loses its children when they are drawn: they
    // are kept here)
    femOverlay?: Record<string, THREE.Object3D[]>;
}

const overlayOf = (scene: THREE.Object3D): Record<string, THREE.Object3D[]> => (scene.userData as FemOverlayData).femOverlay ?? {};

// the objects of a FEM model put in a model (no name: those of all of them; none: it has no FEM model over a scene)
export const femOverlayObjects = (model: ObjectMap | null | undefined, name?: string): THREE.Object3D[] => {
    if (!model?.scene) return [];
    const overlay = overlayOf(model.scene);
    return name === undefined ? Object.values(overlay).flat() : overlay[name] ?? [];
};

const emptyModel = (): ObjectMap => ({ nodes: {}, materials: {}, animations: [], scene: new THREE.Group() });

const tag = (obj: THREE.Object3D, source: string) =>
    obj.traverse((o) => {
        o.userData = { ...o.userData, femModel: source };
    });

// The scene (none: the FEM models alone) with the FEM models' objects at its top level, in their order, unplaced
// (placeFemModels). Each object says its FEM model (userData.femModel: femModels.ts); those of the scene are of the
// "Scene FEM" when it keeps them (keepSceneFem), else they are generic objects.
export const composeFemScene = (scene: ObjectMap | null, fems: { name: string; map: ObjectMap }[], keepSceneFem = false): ObjectMap => {
    const out = scene ?? emptyModel();
    for (const obj of out.scene.children) {
        if (keepSceneFem) tag(obj, SCENE_FEM);
        else if (obj.userData?.type === "femObject") obj.userData = { ...obj.userData, type: "generic", sceneFemObject: true };
    }
    const overlay: Record<string, THREE.Object3D[]> = {};
    for (const { name, map } of fems) {
        const added: THREE.Object3D[] = [];
        for (const obj of [...map.scene.children]) {
            obj.updateMatrix();
            tag(obj, name);
            obj.userData = { ...obj.userData, femOverlay: true, femLocal: obj.matrix.clone() };
            out.scene.add(obj);
            added.push(obj);
        }
        overlay[name] = added;
        for (const [nodeName, node] of Object.entries(map.nodes)) {
            out.nodes[out.nodes[nodeName] ? `${nodeName}#${name}` : nodeName] = node;
        }
        for (const [key, material] of Object.entries(map.materials)) {
            out.materials[out.materials[key] ? `${key}#${material.uuid}` : key] = material;
        }
    }
    (out.scene.userData as FemOverlayData).femOverlay = overlay;
    return out;
};

// the scene has FEM objects of its own (FEM objects, or drawn as generic ones beside FEM models): they can be separated
// from it (femSplit.ts)
export const hasSceneFemObjects = (model: ObjectMap | null | undefined): boolean => {
    let found = false;
    model?.scene?.traverse((o) => {
        if (!found && (o.userData?.sceneFemObject || (o.userData?.type === "femObject" && !inFemModel(o)))) found = true;
    });
    return found;
};
// (the objects of the FEM models say it with femOverlay true; the scene's userData.femOverlay is their list)
const inFemModel = (o: THREE.Object3D): boolean => {
    for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p.userData?.femOverlay === true) return true;
    return false;
};

// the matrix of a placement: scale, then the rotation (degrees about x, y and z, in that order), then the position
export const femPlacementMatrix = (placement: FemPlacement): THREE.Matrix4 => {
    const [rx, ry, rz] = placement.rotation.map(THREE.MathUtils.degToRad);
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, "XYZ"));
    return new THREE.Matrix4().compose(new THREE.Vector3(...placement.position), q, new THREE.Vector3(placement.scale, placement.scale, placement.scale));
};

// the axes of a FEM model (femDisplay.ts, modelAxesOf) turned by its placement
export const turnedAxes = (axes: number[][] | null, placement: FemPlacement | undefined): number[][] | null => {
    if (!axes || !placement || placement.rotation.every((r) => r === 0)) return axes;
    const turn = femPlacementMatrix({ ...placement, position: [0, 0, 0], scale: 1 });
    return axes.map(([x, y, z]) => new THREE.Vector3(x, y, z).applyMatrix4(turn).toArray());
};

// The placement of a matrix (the inverse of femPlacementMatrix; the gizmo moves the FEM model with a matrix)
export const femPlacementOf = (matrix: THREE.Matrix4): FemPlacement => {
    const position = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    matrix.decompose(position, q, scale);
    const e = new THREE.Euler().setFromQuaternion(q, "XYZ");
    const round = (x: number, digits: number) => Number(x.toFixed(digits));
    return {
        position: [round(position.x, 4), round(position.y, 4), round(position.z, 4)],
        rotation: [e.x, e.y, e.z].map((r) => round(THREE.MathUtils.radToDeg(r), 2)) as [number, number, number],
        scale: round((scale.x + scale.y + scale.z) / 3, 6) || 1,
    };
};

// Puts the objects of each FEM model where its placement says (none: where the FEM model has them). Idempotent: each
// one keeps its own matrix in the FEM model (femLocal). true: some object moved.
export const placeFemModels = (
    model: ObjectMap | null | undefined,
    placementOf: (name: string) => FemPlacement | undefined,
): boolean => {
    if (!model?.scene) return false;
    let moved = false;
    for (const [name, objects] of Object.entries(overlayOf(model.scene))) {
        const p = femPlacementMatrix(placementOf(name) ?? DEFAULT_FEM_PLACEMENT);
        for (const obj of objects) {
            const local = obj.userData.femLocal as THREE.Matrix4 | undefined;
            const m = local ? p.clone().multiply(local) : p;
            const before = obj.matrix.clone();
            m.decompose(obj.position, obj.quaternion, obj.scale);
            obj.updateMatrix();
            if (!before.equals(obj.matrix)) moved = true;
        }
    }
    return moved;
};

// the wireframe of each FEM object follows it (it is drawn apart, with a copy of its transform: ViewerUtils sortObjects)
export const syncFemWireframes = (objects: { node: THREE.Object3D; wireFrameMesh?: THREE.Object3D }[]): void => {
    for (const { node, wireFrameMesh } of objects) {
        if (!wireFrameMesh || !node.userData?.femOverlay) continue;
        wireFrameMesh.position.copy(node.position);
        wireFrameMesh.quaternion.copy(node.quaternion);
        wireFrameMesh.scale.copy(node.scale);
    }
};
