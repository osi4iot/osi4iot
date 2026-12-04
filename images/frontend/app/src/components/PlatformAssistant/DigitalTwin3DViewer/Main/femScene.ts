// A slide's 3D model can be a scene (gltfFile) with a FEM model over it (femGltfFile: what fem.ToViewer gives, or a
// .glb loaded by hand), each a file of its own (admin_api slideModels.ts). The viewer puts the FEM model's objects in
// the scene as objects of its top level, where the 3D Model panel says (femPlacement): so the FEM model can be saved
// again (fem.SaveToSlide) without touching the scene, and moved in it without saving it again. The FEM results are
// those of the FEM model: the objects of the scene that were FEM objects are shown as generic ones.
import * as THREE from "three";
import type { ObjectMap } from "../../../../tools/loadAndParseGltfFile";
import { DEFAULT_FEM_PLACEMENT, type FemPlacement } from "../Workspace/workspaceLayout";

interface FemOverlayData {
    // the FEM model's objects put in the scene (the scene loses its children when they are drawn: they are kept here)
    femOverlay?: THREE.Object3D[];
}

const overlayOf = (scene: THREE.Object3D): THREE.Object3D[] => (scene.userData as FemOverlayData).femOverlay ?? [];

// the FEM model's objects in a model (none: it has no FEM model over a scene)
export const femOverlayObjects = (model: ObjectMap | null | undefined): THREE.Object3D[] => (model?.scene ? overlayOf(model.scene) : []);

const emptyModel = (): ObjectMap => ({ nodes: {}, materials: {}, animations: [], scene: new THREE.Group() });

// The scene (none: the FEM model alone) with the FEM model's objects at its top level, unplaced (placeFemModel)
export const composeFemScene = (scene: ObjectMap | null, fem: ObjectMap): ObjectMap => {
    const out = scene ?? emptyModel();
    for (const obj of out.scene.children) {
        if (obj.userData?.type === "femObject") obj.userData.type = "generic";
    }
    const added: THREE.Object3D[] = [];
    for (const obj of [...fem.scene.children]) {
        obj.updateMatrix();
        obj.userData = { ...obj.userData, femOverlay: true, femLocal: obj.matrix.clone() };
        out.scene.add(obj);
        added.push(obj);
    }
    (out.scene.userData as FemOverlayData).femOverlay = added;
    for (const [name, node] of Object.entries(fem.nodes)) {
        out.nodes[out.nodes[name] ? `${name}#fem` : name] = node;
    }
    for (const [key, material] of Object.entries(fem.materials)) {
        out.materials[out.materials[key] ? `${key}#${material.uuid}` : key] = material;
    }
    return out;
};

// the matrix of a placement: scale, then the rotation (degrees about x, y and z, in that order), then the position
export const femPlacementMatrix = (placement: FemPlacement): THREE.Matrix4 => {
    const [rx, ry, rz] = placement.rotation.map(THREE.MathUtils.degToRad);
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, "XYZ"));
    return new THREE.Matrix4().compose(new THREE.Vector3(...placement.position), q, new THREE.Vector3(placement.scale, placement.scale, placement.scale));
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

// Puts the FEM model's objects where the placement says (none: where the FEM model has them). Idempotent: each one
// keeps its own matrix in the FEM model (femLocal). true: some object moved.
export const placeFemModel = (model: ObjectMap | null | undefined, placement: FemPlacement | undefined): boolean => {
    const objects = femOverlayObjects(model);
    if (objects.length === 0) return false;
    const p = femPlacementMatrix(placement ?? DEFAULT_FEM_PLACEMENT);
    let moved = false;
    for (const obj of objects) {
        const local = obj.userData.femLocal as THREE.Matrix4 | undefined;
        const m = local ? p.clone().multiply(local) : p;
        const before = obj.matrix.clone();
        m.decompose(obj.position, obj.quaternion, obj.scale);
        obj.updateMatrix();
        if (!before.equals(obj.matrix)) moved = true;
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
