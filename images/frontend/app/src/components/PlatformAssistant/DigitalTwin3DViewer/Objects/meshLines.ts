// "Show the mesh" of the sensors, the assets and the generic objects: the edges of the triangles of their model, over
// their surface. (The FEM objects draw those of their elements: FemSimulationObjects.tsx.)
//
// Each mesh of the object gets a copy that shares its geometry, drawn as a wireframe. The copies hang apart, not from the
// object, whose children the viewer goes through to change their materials, to animate them and to pick them; they take
// the place of their mesh at the moment they are drawn, so they follow the animations, the shape keys and the bones.
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { behindFemMesh, isBackdrop } from "../ViewerTools/ViewerUtils";

const DARK = new THREE.Color("#16202b");
const LIGHT = new THREE.Color("#ffffff");

// dark lines over a light surface, and light ones over a dark one
export const meshLineColor = (material: THREE.Material | THREE.Material[] | undefined): THREE.Color => {
    const color = ((Array.isArray(material) ? material[0] : material) as THREE.MeshStandardMaterial | undefined)?.color;
    if (!color) return LIGHT;
    return 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b > 0.1 ? DARK : LIGHT;
};

// A mesh of squares (extras.quads of the glTF, the faces of the domain of a wind around buildings): each two triangles,
// a b c and a c d, are one, drawn without its diagonal
const isQuads = (mesh: THREE.Mesh) => String(mesh.userData.quads) === "true" && !mesh.geometry.index && mesh.geometry.getAttribute("position").count % 6 === 0;
const QUAD_EDGES = [0, 1, 1, 2, 2, 5, 5, 0];
const QUAD_OPACITY = 0.25;
const POLYGON_OPACITY = 0.35;

// A mesh of polygons (extras.polygons of the glTF: the faces of the mesh of OpenFOAM), each a fan of triangles from one of
// its corners: the triangles that go on with the same first corner, each from where the one before ends, are one polygon
// (whoever writes them starts the next one at another corner). It is drawn without the edges inside the polygons, each
// edge once.
export const isPolygons = (obj: THREE.Object3D) => String(obj.userData.polygons) === "true";
const polygonEdges = (index: ArrayLike<number>, points: number): Uint32Array => {
    const seen = new Set<number>();
    const edges: number[] = [];
    const add = (a: number, b: number) => {
        const key = Math.min(a, b) * points + Math.max(a, b);
        if (seen.has(key)) return;
        seen.add(key);
        edges.push(a, b);
    };
    for (let i = 0; i + 2 < index.length; ) {
        const first = index[i];
        add(first, index[i + 1]);
        let last: number;
        do {
            add(index[i + 1], index[i + 2]);
            last = index[i + 2];
            i += 3;
        } while (i + 2 < index.length && index[i] === first && index[i + 1] === last);
        add(last, first);
    }
    return new Uint32Array(edges);
};

const polygonLines = (mesh: THREE.Mesh): THREE.LineSegments => {
    const from = mesh.geometry.getAttribute("position");
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", from);
    geometry.setIndex(new THREE.BufferAttribute(polygonEdges(mesh.geometry.index!.array, from.count), 1));
    const wall = isBackdrop(mesh);
    const material = new THREE.LineBasicMaterial({
        color: wall ? LIGHT : meshLineColor(mesh.material),
        toneMapped: false,
        transparent: true,
        opacity: wall ? QUAD_OPACITY : POLYGON_OPACITY,
        depthWrite: false,
    });
    const line = new THREE.LineSegments(geometry, material);
    follow(line, mesh);
    return line;
};

const quadLines = (mesh: THREE.Mesh): THREE.LineSegments => {
    const from = mesh.geometry.getAttribute("position");
    const positions: number[] = [];
    for (let i = 0; i < from.count; i += 6) for (const k of QUAD_EDGES) positions.push(from.getX(i + k), from.getY(i + k), from.getZ(i + k));
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    const material = new THREE.LineBasicMaterial({ color: LIGHT, toneMapped: false, transparent: true, opacity: QUAD_OPACITY, depthWrite: false });
    const line = new THREE.LineSegments(geometry, material);
    follow(line, mesh);
    return line;
};

// The lines of a wall around the model fade with it: its opacity lets see what it encloses. Those of the other objects
// stay, to see the mesh of a translucent one
const fade = (mesh: THREE.Mesh, line: THREE.Object3D) => {
    if (!isBackdrop(mesh)) return;
    const wall = mesh.material as THREE.Material;
    const lines = (line as THREE.LineSegments).material as THREE.Material;
    lines.opacity = QUAD_OPACITY * Math.min(1, wall.opacity / (wall.userData.gltfOriginal?.opacity || 1));
};

// the lines are drawn where their mesh is at that moment
const follow = (line: THREE.Object3D, mesh: THREE.Mesh, before?: () => void) => {
    line.renderOrder = 1; // after the translucent surfaces
    line.matrixAutoUpdate = false;
    line.matrixWorldAutoUpdate = false;
    line.matrixWorld.copy(mesh.matrixWorld);
    line.frustumCulled = false; // its place is known when it is drawn
    line.raycast = () => undefined;
    line.onBeforeRender = () => {
        line.matrixWorld.copy(mesh.matrixWorld);
        before?.();
    };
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
    follow(line, mesh, () => {
        if (skinned.isSkinnedMesh) (line as THREE.SkinnedMesh).bindMatrixInverse.copy(skinned.bindMatrixInverse);
    });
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
    const pairs: { mesh: THREE.Mesh; line: THREE.Mesh | THREE.LineSegments }[] = [];
    obj.traverse((child) => {
        const mesh = child as THREE.Mesh;
        // (the root of an object with children has a material even if it is not a mesh)
        if (!mesh.isMesh || !mesh.geometry?.getAttribute("position")) return;
        // the surface a little behind its lines, which lie in its plane
        behindFemMesh(mesh.material);
        const line = isPolygons(mesh) && mesh.geometry.index ? polygonLines(mesh) : isQuads(mesh) ? quadLines(mesh) : lineOf(mesh);
        pairs.push({ mesh, line });
        group.add(line);
    });
    const update = () => {
        for (const { mesh, line } of pairs) {
            line.visible = shown(mesh);
            fade(mesh, line);
        }
    };
    update();
    return {
        group,
        update,
        // (the geometry of the others is that of the object)
        dispose: () =>
            pairs.forEach(({ mesh, line }) => {
                (line.material as THREE.Material).dispose();
                if (line.geometry !== mesh.geometry) line.geometry.dispose();
            }),
    };
};

// The lines of an object while they are asked for (to be drawn beside it, in a primitive), or null
export const useMeshLines = (obj: THREE.Object3D, show: boolean): THREE.Group | null => {
    const lines = useMemo(() => (show ? createMeshLines(obj) : null), [obj, show]);
    useEffect(() => () => lines?.dispose(), [lines]);
    useFrame(() => lines?.update());
    return lines?.group ?? null;
};
