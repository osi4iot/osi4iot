// "Show the mesh" of the sensors, the assets and the generic objects: the edges of the triangles of their model, over
// their surface. (The FEM objects draw those of their elements: FemSimulationObjects.tsx.)
//
// Each mesh of the object gets a copy that shares its geometry, drawn as a wireframe. The copies hang apart, not from the
// object, whose children the viewer goes through to change their materials, to animate them and to pick them; they take
// the place of their mesh at the moment they are drawn, so they follow the animations, the shape keys and the bones.
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { behindFemMesh } from "../ViewerTools/ViewerUtils";

const DARK = new THREE.Color("#16202b");
const LIGHT = new THREE.Color("#ffffff");

// dark lines over a light surface, and light ones over a dark one
export const meshLineColor = (material: THREE.Material | THREE.Material[] | undefined): THREE.Color => {
    const color = ((Array.isArray(material) ? material[0] : material) as THREE.MeshStandardMaterial | undefined)?.color;
    if (!color) return LIGHT;
    return 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b > 0.1 ? DARK : LIGHT;
};

const lineOf = (mesh: THREE.Mesh): THREE.Mesh => {
    // translucent: from far away the lines of a fine mesh cover its surface, whose colour is still seen
    const material = new THREE.MeshBasicMaterial({
        color: meshLineColor(mesh.material),
        wireframe: true,
        toneMapped: false,
        transparent: true,
        opacity: 0.35,
        depthWrite: false,
    });
    let line: THREE.Mesh;
    const skinned = mesh as THREE.SkinnedMesh;
    if (skinned.isSkinnedMesh) {
        const copy = new THREE.SkinnedMesh(mesh.geometry, material);
        copy.bindMode = skinned.bindMode;
        copy.bind(skinned.skeleton, skinned.bindMatrix);
        line = copy;
    } else {
        line = new THREE.Mesh(mesh.geometry, material);
    }
    // the same list: the shape keys are animated in it
    line.morphTargetInfluences = mesh.morphTargetInfluences;
    line.morphTargetDictionary = mesh.morphTargetDictionary;
    line.renderOrder = 1; // after the translucent surfaces
    line.matrixAutoUpdate = false;
    line.matrixWorldAutoUpdate = false;
    line.matrixWorld.copy(mesh.matrixWorld);
    line.frustumCulled = false; // its place is known when it is drawn
    line.raycast = () => undefined;
    line.onBeforeRender = () => {
        line.matrixWorld.copy(mesh.matrixWorld);
        if (skinned.isSkinnedMesh) (line as THREE.SkinnedMesh).bindMatrixInverse.copy(skinned.bindMatrixInverse);
    };
    return line;
};

const shown = (object: THREE.Object3D) => {
    for (let o: THREE.Object3D | null = object; o; o = o.parent) if (!o.visible) return false;
    return true;
};

export interface MeshLines {
    group: THREE.Group;
    // those of what is hidden (the object, or a part of it) are hidden
    update: () => void;
    dispose: () => void;
}

export const createMeshLines = (obj: THREE.Object3D): MeshLines => {
    const group = new THREE.Group();
    const pairs: { mesh: THREE.Mesh; line: THREE.Mesh }[] = [];
    obj.traverse((child) => {
        const mesh = child as THREE.Mesh;
        // (the root of an object with children has a material even if it is not a mesh)
        if (!mesh.isMesh || !mesh.geometry?.getAttribute("position")) return;
        // the surface a little behind its lines, which lie in its plane
        behindFemMesh(mesh.material);
        const line = lineOf(mesh);
        pairs.push({ mesh, line });
        group.add(line);
    });
    const update = () => {
        for (const { mesh, line } of pairs) line.visible = shown(mesh);
    };
    update();
    return {
        group,
        update,
        // the geometry is that of the object: only the materials are of the lines
        dispose: () => pairs.forEach(({ line }) => (line.material as THREE.Material).dispose()),
    };
};

// The lines of an object while they are asked for (to be drawn beside it, in a primitive), or null
export const useMeshLines = (obj: THREE.Object3D, show: boolean): THREE.Group | null => {
    const lines = useMemo(() => (show ? createMeshLines(obj) : null), [obj, show]);
    useEffect(() => () => lines?.dispose(), [lines]);
    useFrame(() => lines?.update());
    return lines?.group ?? null;
};
