// Where each vertex of a FEM mesh is in its material (femMaterials.ts), whose texture is three-dimensional: x along the
// grain, y up the courses and the laminations, z across, in the units of the model. From the mesh that is not deformed,
// so that the texture moves with it. The bars have their own: x along each bar, y along the larger side of its section.
import * as THREE from "three";
import type { FemMeshResult } from "./femDisplay";

type V3 = [number, number, number];
const sub = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 | null => {
    const l = Math.hypot(...a);
    return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : null;
};

// The vertices as they are in the scene (its y is up)
export const plainCoords = (positions: ArrayLike<number>): Float32Array => Float32Array.from(positions);

// Along the longest side of the mesh, and up (or across it, if the longest side is the vertical)
export const grainCoords = (positions: ArrayLike<number>): Float32Array => {
    const low = [Infinity, Infinity, Infinity];
    const high = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < positions.length; i++) {
        low[i % 3] = Math.min(low[i % 3], positions[i]);
        high[i % 3] = Math.max(high[i % 3], positions[i]);
    }
    const size = [0, 1, 2].map((a) => high[a] - low[a]);
    const x = size.indexOf(Math.max(...size));
    const y = x === 1 ? 0 : 1;
    const z = 3 - x - y;
    const out = new Float32Array(positions.length);
    for (let i = 0; i + 2 < positions.length; i += 3) {
        out[i] = positions[i + x];
        out[i + 1] = positions[i + y];
        out[i + 2] = positions[i + z];
    }
    return out;
};

// Along each bar. The sections (rings) that share a triangle are of the same bar
export const barCoords = (positions: ArrayLike<number>, mesh: Pick<FemMeshResult, "elemConnectivities" | "rings" | "barAxes">): Float32Array => {
    const index = mesh.elemConnectivities.array;
    const rings = mesh.rings as ArrayLike<number>;
    const vertices = Math.min(index.length, Math.floor(positions.length / 3));
    const at = (i: number): V3 => [positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]];
    const ringOf = (i: number) => rings[index[i] - 1];

    const centres = new Map<number, [number, number, number, number]>();
    const seen = new Uint8Array(rings.length);
    for (let i = 0; i < vertices; i++) {
        const point = index[i] - 1;
        if (seen[point]) continue;
        seen[point] = 1;
        const c = centres.get(rings[point]) ?? [0, 0, 0, 0];
        for (let a = 0; a < 3; a++) c[a] += positions[3 * i + a];
        c[3]++;
        centres.set(rings[point], c);
    }
    centres.forEach((c) => {
        for (let a = 0; a < 3; a++) c[a] /= c[3];
    });

    // the bars, and the direction of each of their sections (the sum of its stretches)
    const parent = new Map<number, number>();
    const root = (r: number): number => {
        let top = r;
        while (parent.has(top)) top = parent.get(top)!;
        while (r !== top) {
            const next = parent.get(r)!;
            parent.set(r, top);
            r = next;
        }
        return top;
    };
    const directions = new Map<number, V3>();
    const stretches = new Set<string>();
    for (let t = 0; t + 2 < vertices; t += 3) {
        const [a, b, c] = [ringOf(t), ringOf(t + 1), ringOf(t + 2)];
        const other = b !== a ? b : c;
        if (other === a) continue;
        const [r, s] = a < other ? [a, other] : [other, a];
        const key = `${r}:${s}`;
        if (stretches.has(key)) continue;
        stretches.add(key);
        const [p, q] = [root(r), root(s)];
        if (p !== q) parent.set(p, q);
        const d = unit(sub(centres.get(s)!, centres.get(r)!));
        if (!d) continue;
        for (const ring of [r, s]) {
            const sum = directions.get(ring) ?? [0, 0, 0];
            directions.set(ring, [sum[0] + d[0], sum[1] + d[1], sum[2] + d[2]]);
        }
    }

    // the local y of each bar, if the results have it
    const sides = new Map<number, V3>();
    const { barAxes } = mesh;
    for (let k = 0; barAxes && 7 * k + 6 < barAxes.length; k++) {
        const ring = barAxes[7 * k];
        if (centres.has(ring) && !sides.has(root(ring))) sides.set(root(ring), [barAxes[7 * k + 4], barAxes[7 * k + 5], barAxes[7 * k + 6]]);
    }
    const axes = new Map<number, [V3, V3, V3]>();
    centres.forEach((_, ring) => {
        const x = unit(directions.get(ring) ?? [1, 0, 0]) ?? [1, 0, 0];
        const across = (v: V3) => {
            const d = dot(v, x);
            const y: V3 = [v[0] - d * x[0], v[1] - d * x[1], v[2] - d * x[2]];
            return Math.hypot(...y) > 1e-3 * Math.hypot(...v) ? unit(y) : null;
        };
        const side = sides.get(root(ring));
        const y = (side && across(side)) ?? across([0, 1, 0]) ?? across([0, 0, 1])!;
        axes.set(ring, [x, y, cross(x, y)]);
    });

    const out = new Float32Array(positions.length);
    // how far each bar goes along its y and its z
    const extents = new Map<number, [number, number]>();
    for (let i = 0; i < vertices; i++) {
        const ring = ringOf(i);
        const [x, y, z] = axes.get(ring)!;
        const p = at(i);
        const d = sub(p, centres.get(ring)!);
        const bar = root(ring);
        out[3 * i] = dot(p, x);
        out[3 * i + 1] = dot(d, y);
        out[3 * i + 2] = dot(d, z);
        const e = extents.get(bar) ?? [0, 0];
        e[0] = Math.max(e[0], Math.abs(out[3 * i + 1]));
        e[1] = Math.max(e[1], Math.abs(out[3 * i + 2]));
        extents.set(bar, e);
    }
    for (let i = 0; i < vertices; i++) {
        const [y, z] = extents.get(root(ringOf(i)))!;
        if (z > 1.001 * y) [out[3 * i + 1], out[3 * i + 2]] = [out[3 * i + 2], out[3 * i + 1]];
    }
    return out;
};

// the attribute of the geometry that the materials read
export const FEM_TEXTURE = "femTexture";

export const setFemTexture = (geometry: THREE.BufferGeometry, original: ArrayLike<number>, mesh: FemMeshResult | null | undefined, grain: boolean): void => {
    const positions = mesh?.positions ?? original;
    const bars = grain && mesh?.rings && mesh.elemConnectivities.array.length * 3 === positions.length;
    const coords = bars ? barCoords(positions, mesh) : grain ? grainCoords(positions) : plainCoords(positions);
    if (coords.length === 3 * geometry.attributes.position.count) geometry.setAttribute(FEM_TEXTURE, new THREE.BufferAttribute(coords, 3));
    else geometry.deleteAttribute(FEM_TEXTURE);
};
