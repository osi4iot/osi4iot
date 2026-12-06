// The value of a result under the pointer: an internal force diagram, or a mesh coloured by a result. The object keeps
// (userData.femProbe) the value of each vertex, as it is drawn: the pointer reads it in the triangle it is on.
import * as THREE from "three";

export interface FemProbe {
    field: string;
    units: string;
    // of each vertex of the geometry, as drawn; with labels, 1 + the label of the vertex (0 none)
    values: ArrayLike<number>;
    // the loads and the supports: what each symbol is (pipelines fem/viewer_symbols.go)
    labels?: string[];
    // a mesh of the model (not a strip nor a symbol): it is still selected as an object
    selectable?: boolean;
}

export const FEM_PROBE = "femProbe";

export const femProbeOf = (object: THREE.Object3D | undefined): FemProbe | undefined =>
    object?.userData?.[FEM_PROBE] as FemProbe | undefined;

// the short names of the forces of the bars (pipelines fem/viewer.go, forceFields)
const SHORT_NAMES: Record<string, string> = {
    Axial_Force: "N",
    Shear_Y: "Vy",
    Shear_Z: "Vz",
    Torsion: "T",
    Bending_Moment_Y: "My",
    Bending_Moment_Z: "Mz",
};

const PREFIXES: [number, string][] = [
    [1e9, "G"],
    [1e6, "M"],
    [1e3, "k"],
];
// units that take a prefix: those of forces and stresses
const PREFIXED = /^(N|N·m|N\/m|N·m\/m|Pa)$/;

// a value with three significant digits, in k, M or G of its unit when it is large
export const formatFemValue = (value: number, units: string): string => {
    let shown = value;
    let unit = units;
    if (PREFIXED.test(units)) {
        const prefix = PREFIXES.find(([size]) => Math.abs(value) >= size);
        if (prefix) {
            shown = value / prefix[0];
            unit = prefix[1] + units;
        }
    }
    const digits = Math.abs(shown) >= 100 || shown === 0 ? 0 : Math.abs(shown) >= 10 ? 1 : 2;
    const text = Math.abs(shown) < 0.01 && shown !== 0 ? shown.toExponential(2) : shown.toFixed(digits);
    return `${text.replace(/^-/, "−")}${unit ? ` ${unit}` : ""}`;
};

export const femProbeLabel = (probe: Pick<FemProbe, "field" | "units" | "labels">, value: number): string =>
    probe.labels
        ? (probe.labels[Math.round(value) - 1] ?? "")
        : `${SHORT_NAMES[probe.field] ?? probe.field.replace(/_/g, " ")} = ${formatFemValue(value, probe.units)}`;

const triangle = new THREE.Triangle();
const local = new THREE.Vector3();
const weights = new THREE.Vector3();

// the value at the point where a ray meets the object, between the vertices of its triangle
export const femProbeValue = (probe: FemProbe, hit: THREE.Intersection): number | undefined => {
    const face = hit.face;
    const position = (hit.object as THREE.Mesh).geometry?.attributes?.position as THREE.BufferAttribute | undefined;
    if (!face || !position) return undefined;
    const corners = [face.a, face.b, face.c];
    if (corners.some((i) => i >= probe.values.length)) return undefined;
    // a symbol: the label of the triangle (not between two)
    if (probe.labels) return probe.values[face.a] > 0 ? probe.values[face.a] : undefined;
    triangle.setFromAttributeAndIndices(position, face.a, face.b, face.c);
    hit.object.worldToLocal(local.copy(hit.point));
    if (triangle.getBarycoord(local, weights) === null) return probe.values[face.a];
    return weights.x * probe.values[face.a] + weights.y * probe.values[face.b] + weights.z * probe.values[face.c];
};
