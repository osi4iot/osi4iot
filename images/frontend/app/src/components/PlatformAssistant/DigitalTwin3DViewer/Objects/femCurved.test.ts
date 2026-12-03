import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { FEM_CORNERS, femCurvedAttributes, femCurvedValue, setFemValues } from "./femCurved";
import { FEM_VALUE } from "./femResultMaterial";

// a square of n × n cells in the plane z = 0 (in 3D, tilted), two triangles each, every triangle with its own vertices
const grid = (n: number, tilt = false): Float32Array => {
    const out: number[] = [];
    const point = (i: number, j: number) => {
        const x = i / n;
        const y = j / n;
        return tilt ? [x, y * 0.6, y * 0.8] : [x, y, 0];
    };
    for (let i = 0; i < n; i++)
        for (let j = 0; j < n; j++) {
            out.push(...point(i, j), ...point(i + 1, j), ...point(i + 1, j + 1));
            out.push(...point(i, j), ...point(i + 1, j + 1), ...point(i, j + 1));
        }
    return new Float32Array(out);
};

const valuesOf = (positions: Float32Array, f: (x: number, y: number, z: number) => number) => {
    const out = new Float32Array(positions.length / 3);
    for (let i = 0; i < out.length; i++) out[i] = f(positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]);
    return out;
};

// the value of the triangle t at the barycentric coordinates (u, v, w)
const at = (a: ReturnType<typeof femCurvedAttributes>, t: number, u: number, v: number, w: number) =>
    femCurvedValue(a.corners.subarray(9 * t), a.edgesA.subarray(9 * t), a.edgesB.subarray(9 * t), u, v, w);

describe("the curved interpolation of the FEM results", () => {
    it("is exact for a linear result, also on a surface tilted in 3D", () => {
        for (const tilt of [false, true]) {
            const p = grid(4, tilt);
            const f = (x: number, y: number, z: number) => 0.2 + 0.3 * x + 0.25 * y + 0.1 * z;
            const a = femCurvedAttributes(valuesOf(p, f), p);
            for (let t = 0; t < p.length / 9; t++) {
                const [u, v, w] = [0.2, 0.5, 0.3];
                const x = [0, 1, 2].map((k) => u * p[9 * t + k] + v * p[9 * t + 3 + k] + w * p[9 * t + 6 + k]);
                expect(at(a, t, u, v, w)).toBeCloseTo(f(x[0], x[1], x[2]), 5);
            }
        }
    });

    it("passes by the nodes, and rounds a maximum: no pyramid", () => {
        const p = grid(4);
        // a dome with its top at the centre (0.5, 0.5), a node of the mesh
        const f = (x: number, y: number) => 1 - 2 * ((x - 0.5) ** 2 + (y - 0.5) ** 2);
        const values = valuesOf(p, f);
        const a = femCurvedAttributes(values, p);
        let checked = 0;
        for (let t = 0; t < p.length / 9; t++) {
            expect(at(a, t, 1, 0, 0)).toBeCloseTo(values[3 * t], 6);
            expect(at(a, t, 0, 0, 1)).toBeCloseTo(values[3 * t + 2], 6);
            // in a triangle with the top: near it the curved value is above the plane, closer to the dome
            const top = [0, 1, 2].find((k) => Math.abs(p[9 * t + 3 * k] - 0.5) < 1e-6 && Math.abs(p[9 * t + 3 * k + 1] - 0.5) < 1e-6);
            if (top === undefined) continue;
            const bary = [0.1, 0.1, 0.1];
            bary[top] = 0.8;
            const x = [0, 1].map((c) => bary.reduce((s, b, k) => s + b * p[9 * t + 3 * k + c], 0));
            const linear = bary.reduce((s, b, k) => s + b * values[3 * t + k], 0);
            const curved = at(a, t, bary[0], bary[1], bary[2]);
            const exact = f(x[0], x[1]);
            expect(curved).toBeGreaterThan(linear);
            expect(Math.abs(curved - exact)).toBeLessThan(Math.abs(linear - exact) / 2);
            checked++;
        }
        expect(checked).toBe(6);
    });

    it("is flat on a node with a minimum, also when the minimum is not just on it: no crease along an edge", () => {
        const p = grid(4);
        // the true minimum at (0.6, 0.5), the smallest node value at (0.5, 0.5)
        const values = valuesOf(p, (x, y) => (x - 0.6) ** 2 + 0.5 * (y - 0.5) ** 2);
        const a = femCurvedAttributes(values, p);
        let checked = 0;
        for (let i = 0; i < values.length; i++) {
            if (Math.abs(p[3 * i] - 0.5) > 1e-6 || Math.abs(p[3 * i + 1] - 0.5) > 1e-6) continue;
            // the control points of the edges that leave the node have its value
            const t = Math.floor(i / 3);
            const k = i % 3;
            const fromNode = [
                [a.edgesA[9 * t], a.edgesB[9 * t + 1]],
                [a.edgesA[9 * t + 1], a.edgesA[9 * t + 2]],
                [a.edgesB[9 * t], a.edgesB[9 * t + 2]],
            ][k];
            for (const c of fromNode) expect(c).toBeCloseTo(values[i], 6);
            checked++;
        }
        expect(checked).toBe(6);
    });

    it("joins two triangles along their edge, and keeps the colours between those of the nodes", () => {
        const p = grid(3, true);
        const values = valuesOf(p, (x, y) => Math.sin(4 * x) * Math.cos(3 * y) * 0.5 + 0.5);
        const a = femCurvedAttributes(values, p);
        // the diagonal of the first cell: the vertices 0 and 2 of the first triangle, 0 and 1 of the second
        for (const s of [0.25, 0.5, 0.8]) expect(at(a, 0, 1 - s, 0, s)).toBeCloseTo(at(a, 1, 1 - s, s, 0), 6);
        for (let i = 0; i < a.edgesA.length; i++) {
            for (const e of [a.edgesA[i], a.edgesB[i]]) {
                expect(e).toBeGreaterThanOrEqual(Math.min(...values) - 1e-6);
                expect(e).toBeLessThanOrEqual(Math.max(...values) + 1e-6);
            }
        }
    });

    it("is set only on a geometry whose triangles have their own vertices", () => {
        const p = grid(2);
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.BufferAttribute(p, 3));
        const values = valuesOf(p, (x) => x);
        setFemValues(geometry, values, p);
        expect(geometry.getAttribute(FEM_VALUE).array).toBe(values);
        expect(geometry.getAttribute(FEM_CORNERS)).toBeDefined();
        geometry.setIndex([0, 1, 2]);
        setFemValues(geometry, values, p);
        expect(geometry.getAttribute(FEM_CORNERS)).toBeUndefined();
    });
});
