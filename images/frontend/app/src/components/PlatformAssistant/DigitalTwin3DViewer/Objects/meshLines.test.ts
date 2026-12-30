import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { findMaterial } from "../ViewerTools/ViewerUtils";
import { createMeshLines, meshLineColor } from "./meshLines";

const box = (color: string) => new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ color }));

describe("the mesh of the objects that are not FEM", () => {
    it("is a wireframe of each mesh of the object, at its place, that is not picked nor hangs from it", () => {
        const root = new THREE.Group();
        const part = box("#ffffff");
        part.position.set(1, 2, 3);
        root.add(part, box("#101010"));
        const lines = createMeshLines(root);
        expect(lines.group.children).toHaveLength(2);
        expect(root.children).toHaveLength(2);
        const line = lines.group.children[0] as THREE.Mesh;
        expect(line.geometry).toBe(part.geometry);
        expect((line.material as THREE.MeshBasicMaterial).wireframe).toBe(true);
        expect((part.material as THREE.Material).polygonOffset).toBe(true);
        root.updateMatrixWorld(true);
        (line.onBeforeRender as () => void)();
        expect(new THREE.Vector3().setFromMatrixPosition(line.matrixWorld).toArray()).toEqual([1, 2, 3]);
        const ray = new THREE.Raycaster(new THREE.Vector3(1, 2, 10), new THREE.Vector3(0, 0, -1));
        expect(ray.intersectObject(lines.group)).toEqual([]);
        // a hidden part hides its lines
        part.visible = false;
        lines.update();
        expect(lines.group.children.map((l) => l.visible)).toEqual([false, true]);
        root.visible = false;
        lines.update();
        expect(lines.group.children.map((l) => l.visible)).toEqual([false, false]);
    });

    it("follows the shape keys and the bones", () => {
        const bone = new THREE.Bone();
        const mesh = new THREE.SkinnedMesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
        mesh.add(bone);
        mesh.bind(new THREE.Skeleton([bone]));
        mesh.morphTargetInfluences = [0.5];
        const line = createMeshLines(mesh).group.children[0] as THREE.SkinnedMesh;
        expect(line.isSkinnedMesh).toBe(true);
        expect(line.skeleton).toBe(mesh.skeleton);
        expect(line.morphTargetInfluences).toBe(mesh.morphTargetInfluences);
    });

    it("is dark over a light surface and light over a dark one", () => {
        expect(meshLineColor(box("#ffffff").material).getHexString()).not.toBe("ffffff");
        expect(meshLineColor(box("#101010").material).getHexString()).toBe("ffffff");
    });
});

describe("a wall around the model", () => {
    it("keeps its one side, and the other objects have both", () => {
        const materials = { wall: new THREE.MeshStandardMaterial({ side: THREE.FrontSide }) };
        const object = (backdrop?: string) => {
            const mesh = new THREE.Mesh(new THREE.BoxGeometry(), materials.wall);
            if (backdrop) mesh.userData.backdrop = backdrop;
            return mesh;
        };
        expect(findMaterial(object("true"), materials).side).toBe(THREE.FrontSide);
        expect(findMaterial(object(), materials).side).toBe(THREE.DoubleSide);
    });
});
