import type { Id } from "../../types/id";
// The GeoJSON of a site, a building or a land with its floors and spaces (docs/lugares_y_espacios.md §4). Pure: no
// database.
//
// A floor is a FeatureCollection: its first feature is its outline and each other one a space, with its name in the
// property "name". The file of a site may have it all: each feature says what it is (properties kind: building, land,
// floor or space) and the floors and spaces, their floor number (property floor).

export type Point = [number, number]; // longitude, latitude

export interface IGeometry {
	type: "Polygon" | "MultiPolygon";
	coordinates: number[][][] | number[][][][];
}

export interface IFeature {
	type: "Feature";
	properties: Record<string, unknown> | null;
	geometry: IGeometry;
}

export interface IFeatureCollection {
	type: "FeatureCollection";
	features: IFeature[];
}

export type SiteKind = "building" | "land";

// a floor of a file: its features, the outline first
export interface ISiteFloor {
	floorNumber: number;
	name: string | null;
	features: IFeature[];
}

// a file: the outline of the site (null in the file of a floor) and its floors (null: it says nothing of them)
export interface ISiteFile {
	outline: IFeature;
	floors: ISiteFloor[] | null;
}

export interface ISpaceShape {
	uid: string | null;
	name: string | null;
	geometry: IGeometry;
}

export const SPACE_NAME_MAX = 80;
const MAX_FEATURES = 20_000;
const MAX_FLOORS = 200;

const parts = (g: IGeometry): number[][][][] => (g.type === "Polygon" ? [g.coordinates as number[][][]] : (g.coordinates as number[][][][]));

const ringArea = (ring: number[][]): number => {
	// from its first point: the coordinates are large next to the size of a room
	const [x0, y0] = ring[0];
	let sum = 0;
	for (let i = 0; i < ring.length - 1; i++) {
		sum += (ring[i][0] - x0) * (ring[i + 1][1] - y0) - (ring[i + 1][0] - x0) * (ring[i][1] - y0);
	}
	return Math.abs(sum) / 2;
};

// in square degrees: only to compare shapes of the same place
export const areaOf = (g: IGeometry): number =>
	parts(g).reduce((sum, rings) => sum + ringArea(rings[0]) - rings.slice(1).reduce((holes, r) => holes + ringArea(r), 0), 0);

const inRing = ([x, y]: Point, ring: number[][]): boolean => {
	let inside = false;
	for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
		const [xi, yi] = ring[i];
		const [xj, yj] = ring[j];
		if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
	}
	return inside;
};

export const contains = (g: IGeometry, p: Point): boolean =>
	parts(g).some((rings) => inRing(p, rings[0]) && !rings.slice(1).some((hole) => inRing(p, hole)));

// A point well inside a shape, far from its walls: the best of the middles of what some horizontal lines cut of it. (The
// point of turf is a corner of the shape when its centre is out of it, as in an L.)
export const pointIn = (g: IGeometry): Point => {
	const rings = parts(g).flat();
	const ys = rings.flat().map((p) => p[1]);
	const [south, north] = [ys.reduce((a, b) => Math.min(a, b)), ys.reduce((a, b) => Math.max(a, b))];
	const shrink = Math.cos((south * Math.PI) / 180);
	const clearance = (x: number, y: number): number => {
		let best = Infinity;
		for (const ring of rings) {
			for (let i = 1; i < ring.length; i++) {
				const [ax, ay] = [(ring[i - 1][0] - x) * shrink, ring[i - 1][1] - y];
				const [dx, dy] = [(ring[i][0] - ring[i - 1][0]) * shrink, ring[i][1] - ring[i - 1][1]];
				const length = dx * dx + dy * dy;
				const t = length > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length)) : 0;
				best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
			}
		}
		return best;
	};
	let point: Point = [rings[0][0][0], rings[0][0][1]];
	let most = -1;
	const LINES = 31;
	for (let k = 0; k < LINES; k++) {
		const y = south + ((k + 0.5) / LINES) * (north - south);
		const cuts: number[] = [];
		for (const ring of rings) {
			for (let i = 1; i < ring.length; i++) {
				const [[x1, y1], [x2, y2]] = [ring[i - 1], ring[i]];
				if (y1 > y !== y2 > y) cuts.push(x1 + ((x2 - x1) * (y - y1)) / (y2 - y1));
			}
		}
		cuts.sort((a, b) => a - b);
		for (let i = 1; i < cuts.length; i += 2) {
			const x = (cuts[i - 1] + cuts[i]) / 2;
			const space = clearance(x, y);
			if (space > most) {
				most = space;
				point = [x, y];
			}
		}
	}
	return point;
};

// [[south, west], [north, east]], as Leaflet takes them
export const boundsOf = (g: IGeometry): number[][] => {
	let [south, west, north, east] = [90, 180, -90, -180];
	for (const rings of parts(g)) {
		for (const [x, y] of rings[0]) {
			south = Math.min(south, y);
			north = Math.max(north, y);
			west = Math.min(west, x);
			east = Math.max(east, x);
		}
	}
	return [
		[south, west],
		[north, east],
	];
};

const geometryProblem = (g: unknown): string | null => {
	const geometry = g as IGeometry | null;
	if (!geometry || (geometry.type !== "Polygon" && geometry.type !== "MultiPolygon")) return "is not a polygon";
	const isRing = (r: unknown): boolean =>
		Array.isArray(r) &&
		r.length >= 4 &&
		r.every((p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90);
	const isPolygon = (p: unknown): boolean => Array.isArray(p) && p.length > 0 && p.every(isRing);
	const ok = geometry.type === "Polygon"
		? isPolygon(geometry.coordinates)
		: Array.isArray(geometry.coordinates) && geometry.coordinates.length > 0 && (geometry.coordinates as unknown[]).every(isPolygon);
	if (!ok) return "is not a closed polygon in degrees (longitude, latitude)";
	return areaOf(geometry) > 0 ? null : "has no surface";
};

const textOf = (properties: Record<string, unknown> | null, key: string): string | null => {
	const found = Object.entries(properties ?? {}).find(([k]) => k.toLowerCase() === key);
	const value = found && (typeof found[1] === "string" || typeof found[1] === "number") ? String(found[1]).trim() : "";
	return value === "" ? null : value.slice(0, SPACE_NAME_MAX);
};

export const nameOf = (f: IFeature): string | null => textOf(f.properties, "name");
const kindOf = (f: IFeature): string => (textOf(f.properties, "kind") ?? "").toLowerCase();

const outlineFirst = (features: IFeature[]): IFeature[] => {
	const areas = features.map((f) => areaOf(f.geometry));
	const largest = areas.indexOf(Math.max(...areas));
	// (an outline drawn as its only space, or almost, stays as it is)
	if (largest <= 0 || areas[largest] < areas[0] * 1.0001) return features;
	return [features[largest], ...features.filter((_, i) => i !== largest)];
};

// The features of a GeoJSON, or what is wrong in it
export const featuresOf = (geoJson: unknown): IFeature[] | string => {
	let data = geoJson;
	if (typeof data === "string") {
		try {
			data = JSON.parse(data);
		} catch {
			return "The GeoJSON is not valid JSON";
		}
	}
	const features = (data as IFeatureCollection | null)?.features;
	if ((data as IFeatureCollection | null)?.type !== "FeatureCollection" || !Array.isArray(features) || features.length === 0) {
		return "The GeoJSON is a FeatureCollection with at least one feature";
	}
	if (features.length > MAX_FEATURES) return `The GeoJSON has more than ${MAX_FEATURES} features`;
	for (let i = 0; i < features.length; i++) {
		const problem = geometryProblem(features[i]?.geometry);
		if (problem) {
			const name = features[i] ? nameOf(features[i]) : null;
			return `The feature ${i + 1}${name ? ` (${name})` : ""} ${problem}`;
		}
	}
	return features;
};

// The file of a floor: its features with the outline (the largest) first, or what is wrong
export const parseFloorFile = (geoJson: unknown): IFeature[] | string => {
	const features = featuresOf(geoJson);
	return typeof features === "string" ? features : outlineFirst(features);
};

// The file of a site, or what is wrong in it. Without "kind" in its features it is as before: the outline of a building,
// or a land with its outline and its spaces.
export const parseSiteFile = (geoJson: unknown, kind: SiteKind): ISiteFile | string => {
	const features = featuresOf(geoJson);
	if (typeof features === "string") return features;
	if (!features.some((f) => kindOf(f) === "floor" || kindOf(f) === "space")) {
		if (kind === "building") return { outline: features[0], floors: null };
		const ordered = outlineFirst(features);
		return { outline: ordered[0], floors: [{ floorNumber: 0, name: null, features: ordered }] };
	}
	const outlines = features.filter((f) => kindOf(f) === "building" || kindOf(f) === "land");
	if (outlines.length !== 1) return `The file has ${outlines.length} features of kind building or land: it has one, the outline of the site`;
	const floors = new Map<number, { outline: IFeature | null; spaces: IFeature[] }>();
	for (const [i, f] of features.entries()) {
		const what = kindOf(f);
		if (what === "building" || what === "land") continue;
		if (what !== "floor" && what !== "space") return `The feature ${i + 1} has no kind: building, land, floor or space`;
		const text = textOf(f.properties, "floor") ?? (kind === "land" ? "0" : "");
		const floorNumber = Number(text);
		if (text === "" || !Number.isInteger(floorNumber) || Math.abs(floorNumber) > 1000) {
			return `The feature ${i + 1}${nameOf(f) ? ` (${nameOf(f)})` : ""} does not say its floor: an integer in the property "floor"`;
		}
		if (kind === "land" && floorNumber !== 0) return "A land has only the floor 0, the ground";
		const floor = floors.get(floorNumber) ?? { outline: null, spaces: [] };
		if (what === "space") floor.spaces.push(f);
		else if (floor.outline) return `The floor ${floorNumber} has two outlines (features of kind floor)`;
		else floor.outline = f;
		floors.set(floorNumber, floor);
	}
	if (floors.size > MAX_FLOORS) return `A site has at most ${MAX_FLOORS} floors`;
	const out: ISiteFloor[] = [];
	for (const [floorNumber, { outline, spaces }] of [...floors].sort((a, b) => a[0] - b[0])) {
		// the ground of a land is its own outline
		const own = outline ?? (kind === "land" ? outlines[0] : null);
		if (!own) return `The floor ${floorNumber} has spaces but no outline (a feature of kind floor)`;
		out.push({ floorNumber, name: outline ? nameOf(outline) : null, features: [own, ...spaces] });
	}
	return { outline: outlines[0], floors: out };
};

export const spaceShapes = (features: IFeature[]): ISpaceShape[] =>
	features.slice(1).map((f) => ({ uid: textOf(f.properties, "uid"), name: nameOf(f), geometry: f.geometry }));

// Which space of a floor each one of a new file is: by its uid (a file downloaded from the platform), by the name the
// file gives it, and by its shape (each one has the other's middle point, with a similar surface). A name the platform
// gave ("Space 3") says nothing of a file without names. Returns the index of the existing one, or null: a new space.
export const matchSpaces = (existing: { uid: string; name: string; geometry: IGeometry }[], found: ISpaceShape[]): (number | null)[] => {
	const match: (number | null)[] = found.map((): null => null);
	const taken = new Set<number>();
	const take = (i: number, k: number) => {
		match[i] = k;
		taken.add(k);
	};
	const by = (same: (e: (typeof existing)[number], f: ISpaceShape) => boolean) =>
		found.forEach((f, i) => {
			if (match[i] !== null) return;
			const k = existing.findIndex((e, n) => !taken.has(n) && same(e, f));
			if (k >= 0) take(i, k);
		});
	by((e, f) => f.uid !== null && f.uid === e.uid);
	by((e, f) => f.name !== null && f.name.toLowerCase() === e.name.toLowerCase());
	const shape = (geometry: IGeometry) => ({ geometry, area: areaOf(geometry), point: pointIn(geometry) });
	const olds = existing.map((e) => shape(e.geometry));
	const pairs: { i: number; k: number; ratio: number }[] = [];
	found.forEach((f, i) => {
		if (match[i] !== null) return;
		const n = shape(f.geometry);
		olds.forEach((o, k) => {
			if (taken.has(k)) return;
			const ratio = Math.min(n.area, o.area) / Math.max(n.area, o.area);
			if (ratio > 0.5 && contains(o.geometry, n.point) && contains(n.geometry, o.point)) pairs.push({ i, k, ratio });
		});
	});
	// the most alike first
	for (const { i, k } of pairs.sort((a, b) => b.ratio - a.ratio)) if (match[i] === null && !taken.has(k)) take(i, k);
	return match;
};

// The names of the spaces of a floor, each one different: the one of the file, the one it had, or "Space n"
export const spaceNames = (wanted: (string | null)[]): string[] => {
	const used = new Set<string>();
	const names = wanted.map((name): string | null => {
		if (name === null) return null;
		let out = name;
		for (let n = 2; used.has(out.toLowerCase()); n++) out = `${name.slice(0, SPACE_NAME_MAX - 6)} (${n})`;
		used.add(out.toLowerCase());
		return out;
	});
	return names.map((name, i) => {
		if (name !== null) return name;
		let n = i + 1;
		while (used.has(`space ${n}`)) n++;
		used.add(`space ${n}`);
		return `Space ${n}`;
	});
};

export interface IPlaceFloor {
	floorId: Id;
	// the whole floor, or only these spaces of it
	whole: boolean;
	outline: IGeometry | null;
	spaces: { id: Id; geometry: IGeometry }[];
}

// Where a point is among the floors and spaces a group has: in the smallest space that contains it (a hall may surround
// rooms) or, in a floor it has whole, in the floor. The floors of a building are one above another: the preferred one
// first, and any other only when it is the only one.
export const locate = (floors: IPlaceFloor[], p: Point, preferredFloorId: Id | null): { floorId: Id; spaceId: Id | null } | null => {
	const inFloor = (f: IPlaceFloor) => {
		const spaces = f.spaces.filter((s) => contains(s.geometry, p)).sort((a, b) => areaOf(a.geometry) - areaOf(b.geometry));
		if (spaces.length) return { floorId: f.floorId, spaceId: spaces[0].id };
		return f.whole && f.outline && contains(f.outline, p) ? { floorId: f.floorId, spaceId: null } : null;
	};
	const preferred = floors.find((f) => f.floorId === preferredFloorId);
	const first = preferred ? inFloor(preferred) : null;
	if (first) return first;
	const others = floors.filter((f) => f !== preferred).map(inFloor).filter((x) => x !== null);
	return others.length === 1 ? others[0] : null;
};

// A site as one file (parseSiteFile reads it back)
export const siteFile = (
	kind: SiteKind,
	name: string,
	outline: IGeometry,
	floors: { floorNumber: number; name: string | null; outline: IGeometry; spaces: { uid: string; name: string; geometry: IGeometry }[] }[]
): IFeatureCollection => ({
	type: "FeatureCollection",
	features: [
		{ type: "Feature", properties: { kind, name }, geometry: outline },
		...floors.flatMap((f): IFeature[] => [
			{ type: "Feature", properties: { kind: "floor", floor: f.floorNumber, ...(f.name ? { name: f.name } : {}) }, geometry: f.outline },
			...f.spaces.map((s): IFeature => ({
				type: "Feature",
				properties: { kind: "space", floor: f.floorNumber, name: s.name, uid: s.uid },
				geometry: s.geometry,
			})),
		]),
	],
});
