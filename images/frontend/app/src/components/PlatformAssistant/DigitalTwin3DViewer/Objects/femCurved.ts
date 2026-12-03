// The curved interpolation of the FEM results between the nodes. Each triangle of a FEM mesh has its own three vertices
// (pipelines fem/viewer.go). With the values of its corners alone, the colour inside it is a plane: where the result has
// a maximum or a minimum the planes around the node form a pyramid, and its edges are seen as lines along the mesh. Here
// each node also has a slope (the mean of the gradients of the triangles around it, weighted by their areas) and each
// triangle is a cubic Bézier triangle that passes by the values of its corners with those slopes (as the PN triangles):
// at an extreme the slope is about zero and the surface is a dome. Along an edge the curve depends only on its two
// nodes, so two triangles meet without a jump. The control points of each edge are kept between the values of its ends:
// the colours do not go beyond those of the nodes. The GPU evaluates the surface at each pixel (femResultMaterial.ts).
import * as THREE from "three";
import { FEM_VALUE } from "./femResultMaterial";

// the values of the corners of the triangle, and the control points of its edges (the same in its three vertices)
export const FEM_CORNERS = "femCorners";
export const FEM_EDGES_A = "femEdgesA";
export const FEM_EDGES_B = "femEdgesB";

interface CurvedMesh {
    // the node of each vertex (the vertices at the same point)
    node: Int32Array;
    nodes: number;
    // the gradient of the barycentric coordinate of each vertex in its triangle
    gradient: Float32Array;
    // the area of each triangle
    area: Float32Array;
    positions: ArrayLike<number>;
    border: Uint8Array;
}

const meshes = new WeakMap<object, CurvedMesh>();

const curvedMeshOf = (positions: ArrayLike<number>): CurvedMesh => {
    const known = meshes.get(positions as object);
    if (known) return known;
    const count = Math.floor(positions.length / 3);
    // the vertices at the same point (to a millionth of the size of the mesh) are a node
    const box = new THREE.Box3();
    const p = new THREE.Vector3();
    for (let i = 0; i < count; i++) box.expandByPoint(p.fromArray(positions as number[], 3 * i));
    const tolerance = Math.max(box.isEmpty() ? 0 : box.getSize(p).length(), 1e-30) * 1e-6;
    const node = new Int32Array(count);
    const ids = new Map<string, number>();
    for (let i = 0; i < count; i++) {
        const key = `${Math.round(positions[3 * i] / tolerance)},${Math.round(positions[3 * i + 1] / tolerance)},${Math.round(positions[3 * i + 2] / tolerance)}`;
        let id = ids.get(key);
        if (id === undefined) {
            id = ids.size;
            ids.set(key, id);
        }
        node[i] = id;
    }
    const triangles = Math.floor(count / 3);
    const gradient = new Float32Array(3 * 3 * triangles);
    const area = new Float32Array(triangles);
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const n = new THREE.Vector3();
    const e = new THREE.Vector3();
    const corners = [a, b, c];
    for (let t = 0; t < triangles; t++) {
        a.fromArray(positions as number[], 9 * t);
        b.fromArray(positions as number[], 9 * t + 3);
        c.fromArray(positions as number[], 9 * t + 6);
        n.subVectors(b, a).cross(e.subVectors(c, a));
        const n2 = n.lengthSq();
        // (a degenerate triangle: no gradient)
        if (!(n2 > 0)) continue;
        area[t] = Math.sqrt(n2) / 2;
        // ∇λk = n × (the edge opposite k, going round) / |n|²
        for (let k = 0; k < 3; k++) {
            e.subVectors(corners[(k + 2) % 3], corners[(k + 1) % 3]);
            e.crossVectors(n, e).divideScalar(n2);
            gradient.set([e.x, e.y, e.z], 9 * t + 3 * k);
        }
    }
    // the nodes on a free edge of the mesh: an edge of one triangle only
    const edges = new Map<string, number>();
    for (let t = 0; t < triangles; t++) {
        for (let k = 0; k < 3; k++) {
            const a = node[3 * t + k];
            const b = node[3 * t + ((k + 1) % 3)];
            if (a === b) continue;
            const key = a < b ? `${a},${b}` : `${b},${a}`;
            edges.set(key, (edges.get(key) ?? 0) + 1);
        }
    }
    const border = new Uint8Array(ids.size);
    for (const [key, n] of edges) {
        if (n !== 1) continue;
        const [a, b] = key.split(",").map(Number);
        border[a] = border[b] = 1;
    }
    const mesh = { node, nodes: ids.size, gradient, area, positions, border };
    meshes.set(positions as object, mesh);
    return mesh;
};

// The attributes of the curved interpolation, for the values of the vertices (normalised to the colour scale) and their
// points (the mesh without deformation: the values belong to its points)
export const femCurvedAttributes = (
    values: ArrayLike<number>,
    positions: ArrayLike<number>,
): { corners: Float32Array; edgesA: Float32Array; edgesB: Float32Array } => {
    const mesh = curvedMeshOf(positions);
    const count = mesh.node.length;
    const triangles = Math.floor(count / 3);
    // the slope of each node
    const slope = new Float64Array(3 * mesh.nodes);
    const weight = new Float64Array(mesh.nodes);
    for (let t = 0; t < triangles; t++) {
        const w = mesh.area[t];
        if (!(w > 0)) continue;
        let gx = 0;
        let gy = 0;
        let gz = 0;
        for (let k = 0; k < 3; k++) {
            const f = values[3 * t + k];
            gx += f * mesh.gradient[9 * t + 3 * k];
            gy += f * mesh.gradient[9 * t + 3 * k + 1];
            gz += f * mesh.gradient[9 * t + 3 * k + 2];
        }
        for (let k = 0; k < 3; k++) {
            const id = mesh.node[3 * t + k];
            slope[3 * id] += w * gx;
            slope[3 * id + 1] += w * gy;
            slope[3 * id + 2] += w * gz;
            weight[id] += w;
        }
    }
    // A node inside the mesh with the largest or the smallest value among its neighbours: there the result has a
    // maximum or a minimum, somewhere near the node, and the surface is flat on the node, a dome (on a free edge of the
    // mesh the result may just grow towards it: those nodes keep their slope). (With the mean slope, which is not zero when
    // the extreme is not just on the node, the control points of some edges went beyond the value of the node and were
    // cut: a crease along those edges.)
    const own = new Float64Array(mesh.nodes);
    const owners = new Float64Array(mesh.nodes);
    const lowest = new Float64Array(mesh.nodes).fill(Infinity);
    const highest = new Float64Array(mesh.nodes).fill(-Infinity);
    for (let t = 0; t < triangles; t++) {
        for (let k = 0; k < 3; k++) {
            const i = 3 * t + k;
            const id = mesh.node[i];
            own[id] += values[i];
            owners[id]++;
            for (const j of [3 * t + ((k + 1) % 3), 3 * t + ((k + 2) % 3)]) {
                if (mesh.node[j] === id) continue;
                if (values[j] < lowest[id]) lowest[id] = values[j];
                if (values[j] > highest[id]) highest[id] = values[j];
            }
        }
    }
    for (let id = 0; id < mesh.nodes; id++) {
        const f = owners[id] > 0 ? own[id] / owners[id] : 0;
        const extreme = !mesh.border[id] && (f <= lowest[id] || f >= highest[id]);
        if (weight[id] > 0 && !extreme) for (let j = 0; j < 3; j++) slope[3 * id + j] /= weight[id];
        else slope[3 * id] = slope[3 * id + 1] = slope[3 * id + 2] = 0;
    }
    const P = mesh.positions;
    // the control point of the edge from the vertex i towards j: a third of the way, along the slope of the node of i,
    // between the values of the two ends
    const control = (i: number, j: number): number => {
        const id = mesh.node[i];
        const d =
            slope[3 * id] * (P[3 * j] - P[3 * i]) +
            slope[3 * id + 1] * (P[3 * j + 1] - P[3 * i + 1]) +
            slope[3 * id + 2] * (P[3 * j + 2] - P[3 * i + 2]);
        const fi = values[i];
        const fj = values[j];
        const x = fi + d / 3;
        const lo = fi < fj ? fi : fj;
        const hi = fi < fj ? fj : fi;
        return x < lo ? lo : x > hi ? hi : x;
    };
    const corners = new Float32Array(3 * count);
    const edgesA = new Float32Array(3 * count);
    const edgesB = new Float32Array(3 * count);
    for (let t = 0; t < triangles; t++) {
        const [v0, v1, v2] = [3 * t, 3 * t + 1, 3 * t + 2];
        const c = [values[v0], values[v1], values[v2]];
        const a = [control(v0, v1), control(v1, v0), control(v1, v2)];
        const b = [control(v2, v1), control(v0, v2), control(v2, v0)];
        for (let k = 0; k < 3; k++) {
            corners.set(c, 3 * (3 * t + k));
            edgesA.set(a, 3 * (3 * t + k));
            edgesB.set(b, 3 * (3 * t + k));
        }
    }
    return { corners, edgesA, edgesB };
};

// The value at a point of a triangle (its barycentric coordinates), as the GPU computes it: a cubic Bézier triangle
export const femCurvedValue = (
    corners: ArrayLike<number>,
    edgesA: ArrayLike<number>,
    edgesB: ArrayLike<number>,
    u: number,
    v: number,
    w: number,
): number => {
    const [f0, f1, f2] = [corners[0], corners[1], corners[2]];
    const [c01, c10, c12] = [edgesA[0], edgesA[1], edgesA[2]];
    const [c21, c02, c20] = [edgesB[0], edgesB[1], edgesB[2]];
    const e = (c01 + c10 + c12 + c21 + c02 + c20) / 6;
    const centre = e + (e - (f0 + f1 + f2) / 3) / 2;
    return (
        f0 * u * u * u +
        f1 * v * v * v +
        f2 * w * w * w +
        3 * (c01 * u * u * v + c10 * u * v * v + c12 * v * v * w + c21 * v * w * w + c02 * u * u * w + c20 * u * w * w) +
        6 * centre * u * v * w
    );
};

// Sets on a geometry the values of its vertices, normalised to the colour scale, and those of the curved interpolation
// (not for a geometry with an index: its triangles share vertices)
export const setFemValues = (geometry: THREE.BufferGeometry, values: Float32Array, positions: ArrayLike<number>) => {
    geometry.setAttribute(FEM_VALUE, new THREE.BufferAttribute(values, 1));
    const count = geometry.attributes.position?.count ?? 0;
    if (geometry.index || values.length !== count || positions.length < 3 * count || count % 3 !== 0) {
        for (const name of [FEM_CORNERS, FEM_EDGES_A, FEM_EDGES_B]) geometry.deleteAttribute(name);
        return;
    }
    const { corners, edgesA, edgesB } = femCurvedAttributes(values, positions);
    geometry.setAttribute(FEM_CORNERS, new THREE.BufferAttribute(corners, 3));
    geometry.setAttribute(FEM_EDGES_A, new THREE.BufferAttribute(edgesA, 3));
    // (w = 2: the shader uses the curved interpolation where it is set)
    const edgesB4 = new Float32Array(4 * count);
    for (let i = 0; i < count; i++) edgesB4.set([edgesB[3 * i], edgesB[3 * i + 1], edgesB[3 * i + 2], 2], 4 * i);
    geometry.setAttribute(FEM_EDGES_B, new THREE.BufferAttribute(edgesB4, 4));
};
