import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { FEM_PROBE, femProbeLabel, femProbeOf, femProbeValue, formatFemValue } from "./femProbe";

describe("formatFemValue", () => {
    it("takes forces and moments to k and M, with three digits", () => {
        expect(formatFemValue(-12400, "N·m")).toBe("−12.4 kN·m");
        // the moments of the shells, per unit length
        expect(formatFemValue(-7070, "N·m/m")).toBe("−7.07 kN·m/m");
        expect(formatFemValue(2.5e6, "N")).toBe("2.50 MN");
        expect(formatFemValue(135000, "N")).toBe("135 kN");
        expect(formatFemValue(3.2e8, "Pa")).toBe("320 MPa");
        expect(formatFemValue(850, "N")).toBe("850 N");
        expect(formatFemValue(0, "N")).toBe("0 N");
    });
    it("leaves the other units as they are", () => {
        expect(formatFemValue(1500, "W/m²")).toBe("1500 W/m²");
        expect(formatFemValue(0.0012, "m")).toBe("1.20e-3 m");
    });
});

describe("femProbeLabel", () => {
    it("names the forces of the bars as the diagrams do", () => {
        expect(femProbeLabel({ field: "Bending_Moment_Z", units: "N·m" }, 31250)).toBe("Mz = 31.3 kN·m");
        expect(femProbeLabel({ field: "Axial_Force", units: "N" }, -40000)).toBe("N = −40.0 kN");
        expect(femProbeLabel({ field: "Some_Field", units: "" }, 2)).toBe("Some Field = 2.00");
    });
});

describe("femProbeValue", () => {
    // a strip of two triangles, from x = 0 (value 0) to x = 2 (value 10), moved as a whole
    const strip = () => {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute(
            "position",
            new THREE.BufferAttribute(new Float32Array([0, 0, 0, 2, 0, 0, 2, 1, 0, 0, 0, 0, 2, 1, 0, 0, 1, 0]), 3),
        );
        const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
        mesh.position.set(5, 0, 0);
        mesh.updateMatrixWorld();
        const values = [0, 10, 10, 0, 10, 0];
        mesh.userData[FEM_PROBE] = { field: "Bending_Moment_Z", units: "N·m", values };
        return mesh;
    };
    const hitAt = (mesh: THREE.Mesh, x: number, y: number) => {
        const ray = new THREE.Raycaster(new THREE.Vector3(x, y, 5), new THREE.Vector3(0, 0, -1));
        return ray.intersectObject(mesh)[0];
    };

    it("interpolates in the triangle under the pointer", () => {
        const mesh = strip();
        const probe = femProbeOf(mesh)!;
        expect(femProbeValue(probe, hitAt(mesh, 5.5, 0.2))).toBeCloseTo(2.5, 5);
        expect(femProbeValue(probe, hitAt(mesh, 6.5, 0.8))).toBeCloseTo(7.5, 5);
    });
    it("gives nothing for values that are not of the geometry", () => {
        const mesh = strip();
        const probe = { ...femProbeOf(mesh)!, values: [1, 2] };
        expect(femProbeValue(probe, hitAt(mesh, 5.5, 0.2))).toBeUndefined();
    });
    it("is only in the strips", () => {
        expect(femProbeOf(new THREE.Mesh())).toBeUndefined();
        expect(femProbeOf(undefined)).toBeUndefined();
    });
});
