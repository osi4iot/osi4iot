import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { pickFromInside } from "../ViewerTools/ViewerUtils";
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

    it("of polygons has their edges, each once, and none of the triangles inside them", () => {
        // a pentagon 0 1 2 3 4 and a square 1 5 6 2 beside it, which starts at another corner than the pentagon
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 1, 1, 0, 0.5, 1.5, 0, 0, 1, 0, 2, 0, 0, 2, 1, 0], 3));
        geometry.setIndex([0, 1, 2, 0, 2, 3, 0, 3, 4, 1, 5, 6, 1, 6, 2]);
        const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
        mesh.userData = { polygons: "true" };
        const line = createMeshLines(mesh).group.children[0] as THREE.LineSegments;
        expect(line.isLineSegments).toBe(true);
        expect(line.geometry.getAttribute("position")).toBe(geometry.getAttribute("position"));
        expect([...line.geometry.index!.array]).toEqual([0, 1, 1, 2, 2, 3, 3, 4, 4, 0, 1, 5, 5, 6, 6, 2]);
    });

    it("of squares has no diagonals, and that of a wall around the model fades with it", () => {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0], 3));
        const wall = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ opacity: 0.25 }));
        wall.material.userData.gltfOriginal = { opacity: 0.25 };
        wall.userData = { backdrop: "true", quads: "true" };
        const lines = createMeshLines(wall);
        const line = lines.group.children[0] as THREE.LineSegments;
        expect(line.isLineSegments).toBe(true);
        expect([...line.geometry.getAttribute("position").array]).toEqual([0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0]);
        const whole = (line.material as THREE.Material).opacity;
        wall.material.opacity = 0.05; // the slider at 0.2
        lines.update();
        expect((line.material as THREE.Material).opacity).toBeCloseTo(0.2 * whole);
    });

    it("is dark over a light surface and light over a dark one", () => {
        expect(meshLineColor(box("#ffffff").material).getHexString()).not.toBe("ffffff");
        expect(meshLineColor(box("#101010").material).getHexString()).toBe("ffffff");
    });
});

describe("a wall around the model", () => {
    it("is picked only from inside: the clicks reach what it encloses", () => {
        const wall = new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshStandardMaterial({ side: THREE.DoubleSide }));
        pickFromInside(wall);
        wall.updateMatrixWorld();
        const hits = (z: number) => new THREE.Raycaster(new THREE.Vector3(0.2, 0.1, z), new THREE.Vector3(0, 0, -Math.sign(z))).intersectObject(wall).length;
        expect(hits(5)).toBe(1); // it looks to +z
        expect(hits(-5)).toBe(0);
    });
});
