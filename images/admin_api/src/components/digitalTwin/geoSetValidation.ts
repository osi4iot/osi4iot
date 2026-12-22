// The manifest.json of a geo set (docs/mapas.md §7.1), as pipelines writes it (geo/set.go): checked before it is saved in
// a slide, and the files it names are the only ones signed for the viewers.
export const GEO_FORMAT = "osi4iot-geo";
export const GEO_FORMAT_VERSION = 1;
export const GEO_SET_NAME = /^[A-Za-z0-9_-]{1,40}$/;
// at most, as in pipelines
export const GEO_MAX_CELLS = 1_000_000;
export const GEO_MAX_SIDE = 4000;
export const GEO_MAX_TIMES = 2000;
export const GEO_MAX_VARIABLES = 16;
// the files of a set, together
export const GEO_SET_MAX_BYTES = 1024 * 1024 * 1024;
// sets in a slide
export const GEO_MAX_SETS = 20;

const CRS = /^EPSG:(4326|258(2[89]|3[0-8])|32[67](0[1-9]|[1-5][0-9]|60))$/;
const SET_FOLDER = /^set_[0-9a-f]{16}$/;
const SET_FILE = /^steps_\d{4}-\d{4}\.parquet$/;
const VARIABLE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const COMPONENT = /^[a-z][a-z0-9]{0,7}$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

export interface IGeoGrid {
	crs: string;
	origin: [number, number];
	dx: number;
	dy: number;
	nx: number;
	ny: number;
}

export interface IGeoVariable {
	name: string;
	units?: string;
	kind: "scalar" | "vector";
	components?: [string, string];
}

export interface IGeoFile {
	times: [number, number];
	file: string;
	bytes: number;
}

export interface IGeoManifest {
	format: string;
	version: number;
	name: string;
	source?: string;
	issued?: string;
	attribution?: string;
	grid: IGeoGrid;
	bounds: [number, number, number, number];
	corners: [number, number][];
	times: string[];
	variables: IGeoVariable[];
	path: string;
	files: IGeoFile[];
	ranges: Record<string, [number, number]>;
	// when admin_api saved it (ISO 8601)
	saved?: string;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const lonLat = (p: unknown): boolean =>
	Array.isArray(p) && p.length === 2 && num(p[0]) && num(p[1]) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90;
const text = (v: unknown, max: number): boolean => v === undefined || (typeof v === "string" && v.length <= max);

const gridProblem = (g: unknown): string | null => {
	if (!isObject(g)) return "it has no grid";
	if (typeof g.crs !== "string" || !CRS.test(g.crs)) return "the CRS of its grid is not EPSG:4326 nor a UTM zone";
	if (!Array.isArray(g.origin) || g.origin.length !== 2 || !num(g.origin[0]) || !num(g.origin[1]))
		return "its grid has no origin";
	if (!num(g.dx) || !num(g.dy) || g.dx <= 0 || g.dy <= 0) return "its grid needs positive dx and dy";
	const { nx, ny } = g;
	if (!Number.isInteger(nx) || !Number.isInteger(ny)) return "its grid needs nx and ny";
	const [x, y] = [nx as number, ny as number];
	if (x < 1 || y < 1 || x > GEO_MAX_SIDE || y > GEO_MAX_SIDE || x * y > GEO_MAX_CELLS)
		return `its grid has ${x} × ${y} cells: at most ${GEO_MAX_SIDE} a side and ${GEO_MAX_CELLS} in all`;
	return null;
};

// the manifest, or what is wrong in it
export const validateGeoManifest = (raw: unknown): IGeoManifest | string => {
	if (!isObject(raw)) return "the manifest is not an object";
	const m = raw;
	if (m.format !== GEO_FORMAT || m.version !== GEO_FORMAT_VERSION)
		return `the manifest is not of the format ${GEO_FORMAT} ${GEO_FORMAT_VERSION}`;
	if (typeof m.name !== "string" || !GEO_SET_NAME.test(m.name))
		return "the name of the set has letters, digits, _ and -, at most 40";
	if (!text(m.source, 200) || !text(m.attribution, 500)) return "its source or attribution is too long";
	if (m.issued !== undefined && (typeof m.issued !== "string" || !ISO_TIME.test(m.issued)))
		return "issued is not a time";
	const grid = gridProblem(m.grid);
	if (grid) return grid;
	if (!Array.isArray(m.bounds) || m.bounds.length !== 4 || !m.bounds.every(num)) return "it has no bounds";
	if (!Array.isArray(m.corners) || m.corners.length !== 4 || !m.corners.every(lonLat)) return "it has no corners";
	const times = m.times;
	if (!Array.isArray(times) || times.length === 0 || times.length > GEO_MAX_TIMES)
		return `it has from 1 to ${GEO_MAX_TIMES} times`;
	if (!times.every((t) => typeof t === "string" && ISO_TIME.test(t))) return "its times are not ISO 8601";
	const ms = (times as string[]).map((t) => new Date(t).getTime());
	if (ms.some((t, i) => Number.isNaN(t) || (i > 0 && t <= ms[i - 1]))) return "its times do not go forward";
	const variables = m.variables;
	if (!Array.isArray(variables) || variables.length === 0 || variables.length > GEO_MAX_VARIABLES)
		return `it has from 1 to ${GEO_MAX_VARIABLES} variables`;
	const names = new Set<string>();
	for (const v of variables as unknown[]) {
		if (!isObject(v) || typeof v.name !== "string" || !VARIABLE.test(v.name) || names.has(v.name))
			return "a variable has no valid name";
		names.add(v.name);
		if (!text(v.units, 20)) return `the units of ${v.name} are too long`;
		if (v.kind === "scalar" && v.components === undefined) continue;
		const c = v.components;
		if (
			v.kind !== "vector" ||
			!Array.isArray(c) ||
			c.length !== 2 ||
			!c.every((x) => typeof x === "string" && COMPONENT.test(x)) ||
			c[0] === c[1]
		) {
			return `the variable ${v.name} is a scalar, or a vector of two components`;
		}
	}
	if (typeof m.path !== "string" || !SET_FOLDER.test(m.path)) return "its path is not the folder of a set";
	const files = m.files;
	if (!Array.isArray(files) || files.length === 0) return "it names no files";
	let next = 0;
	for (const f of files as unknown[]) {
		if (!isObject(f) || typeof f.file !== "string" || !SET_FILE.test(f.file) || !num(f.bytes) || f.bytes < 0)
			return "a file of the set is not valid";
		const range = f.times;
		if (!Array.isArray(range) || range[0] !== next || !Number.isInteger(range[1]) || (range[1] as number) < next)
			return "its files do not cover its times in order";
		next = (range[1] as number) + 1;
	}
	if (next !== times.length) return "its files do not cover its times";
	if (
		!isObject(m.ranges) ||
		!Object.values(m.ranges).every((r) => Array.isArray(r) && r.length === 2 && num(r[0]) && num(r[1]))
	)
		return "its ranges are not valid";
	return raw as unknown as IGeoManifest;
};
