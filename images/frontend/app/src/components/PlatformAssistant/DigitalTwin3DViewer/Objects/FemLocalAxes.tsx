// The local axes of the shells of a FEM mesh (pipelines fem: the local x of each element, localX; z is the normal of
// its triangle, y = z × x), or of its bars (barAxes: x and y of each bar at one of its sections; z = x × y): an arrow
// for each, x red, y green and z blue, at the centre of each element or of that section, as drawn (deformed too).
// Lines: thousands of elements are one object.
import * as THREE from "three";
import { FC, useEffect, useMemo } from "react";

// at most this many elements have their axes (evenly chosen)
export const MAX_AXES_ELEMENTS = 4000;

const COLORS = [new THREE.Color(0xff3030), new THREE.Color(0x30d040), new THREE.Color(0x4070ff)];

// The segments of the arrows: two points each, with their colours. positions: the vertices of the mesh (a triangle
// per element, in order, as localX)
export const localAxesSegments = (positions: ArrayLike<number>, localX: ArrayLike<number>, most = MAX_AXES_ELEMENTS) => {
    const elements = Math.min(Math.floor(localX.length / 3), Math.floor(positions.length / 9));
    const step = Math.max(1, Math.ceil(elements / most));
    const points: number[] = [];
    const colors: number[] = [];
    const v = (i: number) => new THREE.Vector3(positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]);
    for (let k = 0; k < elements; k += step) {
        const a = v(3 * k);
        const b = v(3 * k + 1);
        const c = v(3 * k + 2);
        const z = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
        const area2 = z.length();
        if (!(area2 > 0)) continue;
        z.divideScalar(area2);
        const x = new THREE.Vector3(localX[3 * k], localX[3 * k + 1], localX[3 * k + 2]);
        x.addScaledVector(z, -x.dot(z));
        if (!(x.length() > 1e-9)) continue;
        x.normalize();
        const y = new THREE.Vector3().crossVectors(z, x);
        const l = 0.35 * Math.sqrt(area2);
        // a little out of the surface, so that x and y are not hidden in it
        const centre = a.add(b).add(c).divideScalar(3).addScaledVector(z, 0.03 * l);
        pushAxes(points, colors, centre, x, y, z, l);
    }
    return { points: new Float32Array(points), colors: new Float32Array(colors) };
};

// the arrows of the unit vectors x, y, z, of length l, from centre
const pushAxes = (points: number[], colors: number[], centre: THREE.Vector3, x: THREE.Vector3, y: THREE.Vector3, z: THREE.Vector3, l: number) => {
    [x, y, z].forEach((axis, n) => {
        const side = n === 0 ? y : x;
        const tip = centre.clone().addScaledVector(axis, l);
        const back = tip.clone().addScaledVector(axis, -0.28 * l);
        const segments = [
            [centre, tip],
            [tip, back.clone().addScaledVector(side, 0.14 * l)],
            [tip, back.clone().addScaledVector(side, -0.14 * l)],
        ];
        for (const [p, q] of segments) {
            points.push(p.x, p.y, p.z, q.x, q.y, q.z);
            for (let i = 0; i < 2; i++) colors.push(COLORS[n].r, COLORS[n].g, COLORS[n].b);
        }
    });
};

// The segments of the local axes of the bars: at the centre of the section of each (its points, as drawn: a vertex
// each, of the points index − 1), x and y as barAxes gives them (their length that of the arrows), z = x × y.
export const barAxesSegments = (
    positions: ArrayLike<number>,
    index: ArrayLike<number>,
    rings: ArrayLike<number>,
    barAxes: ArrayLike<number>,
    most = MAX_AXES_ELEMENTS,
) => {
    const bars = Math.floor(barAxes.length / 7);
    const step = Math.max(1, Math.ceil(bars / most));
    const wanted = new Map<number, number[]>(); // section: x, y, z, points
    for (let k = 0; k < bars; k += step) wanted.set(barAxes[7 * k], [0, 0, 0, 0]);
    const seen = new Uint8Array(rings.length);
    for (let i = 0; i < index.length && 3 * i + 2 < positions.length; i++) {
        const point = index[i] - 1;
        if (seen[point]) continue;
        seen[point] = 1;
        const c = wanted.get(rings[point]);
        if (!c) continue;
        for (let a = 0; a < 3; a++) c[a] += positions[3 * i + a];
        c[3]++;
    }
    const points: number[] = [];
    const colors: number[] = [];
    for (let k = 0; k < bars; k += step) {
        const c = wanted.get(barAxes[7 * k]);
        if (!c || c[3] === 0) continue;
        const centre = new THREE.Vector3(c[0] / c[3], c[1] / c[3], c[2] / c[3]);
        const x = new THREE.Vector3(barAxes[7 * k + 1], barAxes[7 * k + 2], barAxes[7 * k + 3]);
        const y = new THREE.Vector3(barAxes[7 * k + 4], barAxes[7 * k + 5], barAxes[7 * k + 6]);
        const l = x.length();
        if (!(l > 0) || !(y.length() > 0)) continue;
        x.normalize();
        y.normalize();
        pushAxes(points, colors, centre, x, y, new THREE.Vector3().crossVectors(x, y), l);
    }
    return { points: new Float32Array(points), colors: new Float32Array(colors) };
};

interface Props {
    geometry: THREE.BufferGeometry;
    // the shells
    localX?: ArrayLike<number>;
    // the bars: their axes, and the section of each point and the point of each vertex
    bars?: { barAxes: ArrayLike<number>; rings: ArrayLike<number>; index: ArrayLike<number> };
    // changes when the mesh has been drawn again (results, deformation)
    drawn: unknown;
}

const FemLocalAxes: FC<Props> = ({ geometry, localX, bars, drawn }) => {
    const lines = useMemo(() => {
        const position = geometry.attributes.position;
        const drawnPoints = position ? (position.array as ArrayLike<number>) : [];
        const { points, colors } = bars
            ? barAxesSegments(drawnPoints, bars.index, bars.rings, bars.barAxes)
            : localAxesSegments(drawnPoints, localX ?? []);
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.BufferAttribute(points, 3));
        g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
        const segments = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true }));
        // the pointer does not stop at them
        segments.raycast = () => undefined;
        return segments;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [geometry, localX, bars, drawn]);
    useEffect(
        () => () => {
            lines.geometry.dispose();
            (lines.material as THREE.Material).dispose();
        },
        [lines],
    );
    return <primitive object={lines} />;
};

export default FemLocalAxes;
