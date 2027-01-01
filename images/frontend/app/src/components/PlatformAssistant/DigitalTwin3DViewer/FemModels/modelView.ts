// The drawing of a FEM model that has not been calculated (fem.ModelView of fem_go_lib): its lists of numbers unpacked, and
// what of it is coloured or highlighted.

import type { Geometry } from "./modelMesh";

export interface ViewSelection {
    nodes?: number[];
    elements?: number[];
    boundary?: number[];
    // lines that are not elements: two nodes each
    lines?: number[];
}

export interface ViewSymbols {
    kind: "loads" | "suctions" | "supports";
    case?: string;
    points: string;
    triangles: string;
    labels: string[];
    labelOf: string;
}

export interface ModelView {
    version: number;
    dim: number;
    points: string;
    nodes: string;
    triangles?: string;
    triangleElements?: string;
    triangleQuality?: string;
    edges?: string;
    lines?: string;
    lineElements?: string;
    // the geometry that was meshed, and the number of its face that each triangle is on (0: none)
    geometry?: Geometry;
    triangleFaces?: string;
    // the pieces of its edges and its points, with the number of the edge or the point of each
    geometryLines?: string;
    geometryLineTags?: string;
    geometryPoints?: string;
    geometryPointTags?: string;
    // the surfaces that have no elements, with the number of the face of each triangle
    bareTriangles?: string;
    bareFaces?: string;
    selections: Record<string, ViewSelection>;
    symbols: ViewSymbols[];
}

export interface Drawing {
    dim: number;
    points: Float32Array;
    nodes: Uint32Array;
    triangles: Uint32Array;
    triangleElements: Uint32Array;
    triangleQuality: Float32Array;
    edges: Uint32Array;
    lines: Uint32Array;
    lineElements: Uint32Array;
    geometry: Geometry | undefined;
    triangleFaces: Uint32Array;
    geometryLines: Uint32Array;
    geometryLineTags: Uint32Array;
    geometryPoints: Uint32Array;
    geometryPointTags: Uint32Array;
    bareTriangles: Uint32Array;
    bareFaces: Uint32Array;
    selections: Record<string, ViewSelection>;
    symbols: { kind: ViewSymbols["kind"]; case: string; points: Float32Array; triangles: Uint32Array; labels: string[]; labelOf: Uint32Array }[];
}

const bytesOf = (text = ""): ArrayBuffer => {
    const raw = atob(text);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out.buffer;
};
const uints = (text?: string) => new Uint32Array(bytesOf(text));
// (a list with only zeros is not sent)
const floats = (text: string | undefined, length: number) => (text ? new Float32Array(bytesOf(text)) : new Float32Array(length));

export const unpackView = (v: ModelView): Drawing => {
    const nodes = uints(v.nodes);
    const triangleElements = uints(v.triangleElements);
    return {
        dim: v.dim,
        nodes,
        points: floats(v.points, 3 * nodes.length),
        triangles: uints(v.triangles),
        triangleElements,
        triangleQuality: floats(v.triangleQuality, triangleElements.length),
        edges: uints(v.edges),
        lines: uints(v.lines),
        lineElements: uints(v.lineElements),
        geometry: v.geometry,
        triangleFaces: uints(v.triangleFaces),
        geometryLines: uints(v.geometryLines),
        geometryLineTags: uints(v.geometryLineTags),
        geometryPoints: uints(v.geometryPoints),
        geometryPointTags: uints(v.geometryPointTags),
        bareTriangles: uints(v.bareTriangles),
        bareFaces: uints(v.bareFaces),
        selections: v.selections ?? {},
        symbols: (v.symbols ?? []).map((s) => {
            const labelOf = uints(s.labelOf);
            return { kind: s.kind, case: s.case ?? "", points: floats(s.points, 3 * labelOf.length), triangles: uints(s.triangles), labels: s.labels ?? [], labelOf };
        }),
    };
};

// whether a number is in runs [first, count, …] in ascending order
export const inRuns = (runs: number[] | undefined, n: number): boolean => {
    if (!runs) return false;
    let [lo, hi] = [0, runs.length / 2 - 1];
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (n < runs[2 * mid]) hi = mid - 1;
        else if (n >= runs[2 * mid] + runs[2 * mid + 1]) lo = mid + 1;
        else return true;
    }
    return false;
};

export const countOf = (runs: number[] | undefined): number => (runs ?? []).reduce((sum, n, i) => (i % 2 ? sum + n : sum), 0);

export type ColourBy = "none" | "group" | "material" | "section" | "quality";
export interface Legend {
    label: string;
    color: string;
}

export const PLAIN = "#8d9bb0";
export const BARE = "#5d6673";
const PALETTE = ["#5b8ff9", "#5ad8a6", "#f6bd16", "#e8684a", "#6dc8ec", "#b48ee8", "#ff9d4d", "#4fa8a0", "#ff99c3", "#b8c45a", "#8a7dff", "#c49a6c"];
const paletteColour = (i: number): string => PALETTE[i % PALETTE.length];

// (the colours of the points of a geometry are linear, and not sRGB as those of CSS)
const linear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const rgbOf = (hex: string): number[] => [1, 3, 5].map((i) => linear(parseInt(hex.slice(i, i + 2), 16) / 255));
const QUALITY = [
    { from: 0, label: "Below 0.2: poor", color: "#e5484d" },
    { from: 0.2, label: "0.2 to 0.4", color: "#f59f4a" },
    { from: 0.4, label: "0.4 to 0.6", color: "#f2d55c" },
    { from: 0.6, label: "0.6 to 0.8", color: "#8fce6a" },
    { from: 0.8, label: "0.8 to 1: good", color: "#3fa66b" },
];

// the name of a group, or of a set of elements, by its path in the drawing
const groupAt = (path: string): string | undefined => /^(?:groups|elementSets)\.([^]+)$/.exec(path)?.[1];

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

// The part of each element (its material, its section or its group) and the parts there are
const partsOf = (d: Drawing, data: Record<string, unknown>, by: ColourBy): { names: string[]; of: (element: number) => number } => {
    const names: string[] = [];
    const rules: { runs: number[]; part: number }[] = [];
    const part = (name: string): number => {
        if (!names.includes(name)) names.push(name);
        return names.indexOf(name);
    };
    if (by === "group") {
        // the smallest one that has it: a group with everything hides nothing
        Object.entries(d.selections)
            .filter(([path, s]) => groupAt(path) && s.elements)
            .map(([path, s]) => ({ name: groupAt(path)!, runs: s.elements! }))
            .sort((a, b) => countOf(a.runs) - countOf(b.runs))
            .forEach(({ name, runs }) => rules.push({ runs, part: part(name) }));
    } else {
        const all = Object.keys(isObject(data[`${by}s`]) ? (data[`${by}s`] as object) : {});
        const properties = Array.isArray(data.properties) ? data.properties : [];
        // the later ones go over the earlier ones
        properties.forEach((p, i) => {
            const own = by === "section" && isObject(p) && typeof p.thickness === "number" ? `${p.thickness} m thick` : undefined;
            const name = own ?? (isObject(p) ? p[by] : undefined);
            const runs = d.selections[`properties[${i}]`]?.elements;
            if (typeof name === "string" && runs) rules.unshift({ runs, part: part(name) });
        });
        // (in a CAD file the elements without properties do not exist, and a solid has no section)
        if (all.length === 1 && d.geometry?.from !== "cad") rules.push({ runs: [0, Number.MAX_SAFE_INTEGER], part: part(all[0]) });
    }
    const known = new Map<number, number>();
    const of = (element: number): number => {
        let found = known.get(element);
        if (found === undefined) {
            found = rules.find((r) => inRuns(r.runs, element))?.part ?? -1;
            known.set(element, found);
        }
        return found;
    };
    return { names, of };
};

// the material, the section and the groups of an element, for who clicks on it
export const describeElement = (d: Drawing, data: Record<string, unknown>, element: number): string[] => {
    const out = [`Element ${element}`];
    for (const by of ["material", "section"] as const) {
        const { names, of } = partsOf(d, data, by);
        if (of(element) >= 0) out.push(`${by}: ${names[of(element)]}`);
    }
    const groups = Object.entries(d.selections)
        .filter(([path, s]) => groupAt(path) && inRuns(s.elements, element))
        .map(([path]) => groupAt(path)!);
    if (groups.length > 0) out.push(`groups: ${groups.join(", ")}`);
    return out;
};

export interface Coloured {
    // a colour for each corner of each triangle, and for each end of each bar
    triangles: Float32Array;
    lines: Float32Array;
    legend: Legend[];
}

export const colourOf = (d: Drawing, data: Record<string, unknown>, by: ColourBy): Coloured => {
    const triangles = new Float32Array(3 * d.triangles.length);
    const lines = new Float32Array(3 * d.lines.length);
    const paint = (out: Float32Array, item: number, corners: number, rgb: number[]) => {
        for (let k = 0; k < corners; k++) out.set(rgb, 3 * (corners * item + k));
    };
    const plain = rgbOf(PLAIN);
    if (by === "quality") {
        const colours = QUALITY.map((q) => rgbOf(q.color));
        d.triangleQuality.forEach((q, i) => paint(triangles, i, 3, colours[QUALITY.reduce((found, step, k) => (q >= step.from ? k : found), 0)]));
        d.lineElements.forEach((_, i) => paint(lines, i, 2, plain));
        return { triangles, lines, legend: QUALITY.map(({ label, color }) => ({ label, color })) };
    }
    if (by === "none") {
        d.triangleElements.forEach((_, i) => paint(triangles, i, 3, plain));
        d.lineElements.forEach((_, i) => paint(lines, i, 2, plain));
        return { triangles, lines, legend: [] };
    }
    const { names, of } = partsOf(d, data, by);
    const colours = names.map((_, i) => rgbOf(paletteColour(i)));
    const used = new Set<number>();
    const colourAt = (element: number) => {
        const part = of(element);
        used.add(part);
        return colours[part] ?? plain;
    };
    d.triangleElements.forEach((e, i) => paint(triangles, i, 3, colourAt(e)));
    d.lineElements.forEach((e, i) => paint(lines, i, 2, colourAt(e)));
    const legend = names.map((label, i) => ({ label, color: paletteColour(i) })).filter((_, i) => used.has(i));
    if (used.has(-1)) legend.push({ label: `Without ${by}`, color: PLAIN });
    return { triangles, lines, legend };
};

export interface Highlight {
    triangles: Uint32Array;
    lines: Uint32Array;
    // coordinates
    points: Float32Array;
}

// What is drawn of a selection: its elements, its nodes and its sides or faces
export const highlightOf = (d: Drawing, s: ViewSelection | undefined): Highlight | null => {
    if (!s) return null;
    const triangles: number[] = [];
    const lines: number[] = [];
    const points: number[] = [];
    if (s.elements) {
        d.triangleElements.forEach((e, i) => inRuns(s.elements, e) && triangles.push(d.triangles[3 * i], d.triangles[3 * i + 1], d.triangles[3 * i + 2]));
        d.lineElements.forEach((e, i) => inRuns(s.elements, e) && lines.push(d.lines[2 * i], d.lines[2 * i + 1]));
    }
    if (s.lines) {
        const pointOf = new Map(Array.from(d.nodes, (n, i) => [n, i]));
        for (let i = 0; i + 1 < s.lines.length; i += 2) {
            const [a, b] = [pointOf.get(s.lines[i]), pointOf.get(s.lines[i + 1])];
            if (a !== undefined && b !== undefined) lines.push(a, b);
        }
    }
    if (s.nodes) d.nodes.forEach((n, i) => inRuns(s.nodes, n) && points.push(d.points[3 * i], d.points[3 * i + 1], d.points[3 * i + 2]));
    if (s.boundary) {
        const on = Uint8Array.from(d.nodes, (n) => (inRuns(s.boundary, n) ? 1 : 0));
        if (d.dim === 3) {
            for (let i = 0; i < d.triangles.length; i += 3) {
                const [a, b, c] = [d.triangles[i], d.triangles[i + 1], d.triangles[i + 2]];
                if (on[a] && on[b] && on[c]) triangles.push(a, b, c);
            }
        } else {
            for (let i = 0; i < d.edges.length; i += 2) if (on[d.edges[i]] && on[d.edges[i + 1]]) lines.push(d.edges[i], d.edges[i + 1]);
        }
    }
    if (triangles.length + lines.length + points.length === 0) return null;
    return { triangles: Uint32Array.from(triangles), lines: Uint32Array.from(lines), points: Float32Array.from(points) };
};

// The lines of a geometry that are not bars
export const withoutBars = (d: Drawing): Uint32Array => {
    const key = (list: Uint32Array, i: number) => `${Math.min(list[i], list[i + 1])} ${Math.max(list[i], list[i + 1])}`;
    const bars = new Set<string>();
    for (let i = 0; i < d.lines.length; i += 2) bars.add(key(d.lines, i));
    if (bars.size === 0) return d.geometryLines;
    return d.geometryLines.filter((_, i) => !bars.has(key(d.geometryLines, i - (i % 2))));
};
