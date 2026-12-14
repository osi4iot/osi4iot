// The results drawn with arrows over the mesh (FemVector of femDisplay.ts): the reactions of GiD at their nodes, and the
// principal forces and moments of the shells along their directions, at the centre of each element.
import * as THREE from "three";
import { modelAxesOf, valuesOf, vectorOf, type FemMeshState, type FemResultData } from "./femDisplay";

// at most this many elements have the arrows of a principal value (evenly chosen)
export const MAX_PRINCIPAL_ELEMENTS = 4000;

// An arrow at a node: where its tip is, its direction, and its size with its sign removed
export interface NodalArrow {
    at: [number, number, number];
    direction: [number, number, number];
    size: number;
}

// The arrows of a force or a moment: one for each node with a value (those much smaller than the largest are left out)
export const nodalArrows = (data: FemResultData, meshIndex: number, result: string, state: FemMeshState | undefined, positions: ArrayLike<number>): NodalArrow[] => {
    const of = vectorOf(data, result)?.of;
    const index = data.meshResults[meshIndex]?.elemConnectivities?.array;
    if (!of || !index) return [];
    // a bar has a ring of points at each section: one arrow, at its centre
    const rings = data.meshResults[meshIndex].rings;
    const centres = new Map<number, [number, number, number, number]>();
    if (rings) {
        const counted = new Set<number>();
        for (let i = 0; i < index.length && 3 * i + 2 < positions.length; i++) {
            if (counted.has(index[i])) continue;
            counted.add(index[i]);
            const ring = rings[index[i] - 1];
            const c = centres.get(ring) ?? [0, 0, 0, 0];
            centres.set(ring, [c[0] + positions[3 * i], c[1] + positions[3 * i + 1], c[2] + positions[3 * i + 2], c[3] + 1]);
        }
    }
    const axes = modelAxesOf(data) ?? [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    const components = ["x", "y", "z"].map((c) => (of[c] ? valuesOf(data, meshIndex, of[c], state) : null));
    const seen = new Set<number>();
    const out: NodalArrow[] = [];
    let largest = 0;
    for (let i = 0; i < index.length && 3 * i + 2 < positions.length; i++) {
        const place = rings ? rings[index[i] - 1] : index[i];
        if (seen.has(place)) continue;
        seen.add(place);
        const v = [0, 0, 0];
        components.forEach((c, n) => {
            for (let a = 0; a < 3; a++) v[a] += (c?.[i] || 0) * axes[n][a];
        });
        const size = Math.hypot(v[0], v[1], v[2]);
        if (!(size > 0)) continue;
        largest = Math.max(largest, size);
        const c = centres.get(place);
        out.push({ at: c ? [c[0] / c[3], c[1] / c[3], c[2] / c[3]] : [positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]], direction: [v[0] / size, v[1] / size, v[2] / size], size });
    }
    return out.filter((a) => a.size > 1e-3 * largest);
};

// The segments (two points each) of the double arrows of a principal value, on both sides of the surface: outwards when it
// pulls, inwards when it pushes
export const principalSegments = (
    data: FemResultData,
    meshIndex: number,
    result: string,
    state: FemMeshState | undefined,
    positions: ArrayLike<number>,
    most = MAX_PRINCIPAL_ELEMENTS,
): Float32Array => {
    const vector = vectorOf(data, result);
    const localX = data.meshResults[meshIndex]?.localX;
    if (!vector || !localX) return new Float32Array(0);
    const [xx, yy, xy] = ["xx", "yy", "xy"].map((c) => (vector.of[c] ? valuesOf(data, meshIndex, vector.of[c], state) : null));
    if (!xx || !yy || !xy) return new Float32Array(0);
    const elements = Math.min(Math.floor(localX.length / 3), Math.floor(positions.length / 9));
    const step = Math.max(1, Math.ceil(elements / most));
    const smallest = vector.kind === "principalMin";
    const mean = (list: Float32Array, k: number) => (list[3 * k] + list[3 * k + 1] + list[3 * k + 2]) / 3;
    const at = (k: number) => {
        const [a, b, c] = [mean(xx, k), mean(yy, k), mean(xy, k)];
        return { value: (a + b) / 2 + (smallest ? -1 : 1) * Math.hypot((a - b) / 2, c), angle: 0.5 * Math.atan2(2 * c, a - b) + (smallest ? Math.PI / 2 : 0) };
    };
    let largest = 0;
    for (let k = 0; k < elements; k += step) largest = Math.max(largest, Math.abs(at(k).value) || 0);
    if (!(largest > 0)) return new Float32Array(0);
    const points: number[] = [];
    const corner = (i: number) => new THREE.Vector3(positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]);
    const line = (p: THREE.Vector3, q: THREE.Vector3) => points.push(p.x, p.y, p.z, q.x, q.y, q.z);
    for (let k = 0; k < elements; k += step) {
        const { value, angle } = at(k);
        if (!(Math.abs(value) > 1e-3 * largest)) continue;
        const [a, b, c] = [corner(3 * k), corner(3 * k + 1), corner(3 * k + 2)];
        const z = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
        const area2 = z.length();
        if (!(area2 > 0)) continue;
        z.divideScalar(area2);
        const x = new THREE.Vector3(localX[3 * k], localX[3 * k + 1], localX[3 * k + 2]);
        x.addScaledVector(z, -x.dot(z));
        if (!(x.length() > 1e-9)) continue;
        x.normalize();
        const y = new THREE.Vector3().crossVectors(z, x);
        const along = x.clone().multiplyScalar(Math.cos(angle)).addScaledVector(y, Math.sin(angle));
        const side = new THREE.Vector3().crossVectors(z, along);
        // (of some elements of each group, the arrow takes the room of the group)
        const half = 0.4 * Math.sqrt(area2 * step) * (0.35 + (0.65 * Math.abs(value)) / largest);
        const centre = a.add(b).add(c).divideScalar(3);
        for (const face of [1, -1]) {
            const from = centre.clone().addScaledVector(z, 0.03 * face * half);
            const ends = [1, -1].map((s) => from.clone().addScaledVector(along, s * half));
            line(ends[0], ends[1]);
            [1, -1].forEach((s, e) => {
                // the head: at the end when it pulls, its point towards the centre when it pushes
                const tip = value > 0 ? ends[e] : ends[e].clone().addScaledVector(along, -0.35 * s * half);
                const back = value > 0 ? ends[e].clone().addScaledVector(along, -0.35 * s * half) : ends[e];
                line(tip, back.clone().addScaledVector(side, 0.16 * half));
                line(tip, back.clone().addScaledVector(side, -0.16 * half));
            });
        }
    }
    return new Float32Array(points);
};
