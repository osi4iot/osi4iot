// A Map panel of the Viewer (the frontend's Workspace/map/mapPanel.ts says the same): a base map of the platform
// (baseMap/baseMapAccess.ts) and layers over it, from bottom to top:
//
//   { basemap?, theme: "light" | "dark", view: { center: [lon, lat], zoom, bearing, pitch }, layers: [
//     { id, type: "assets", scope: "twin" | "group" | "subassets", color, trailHours? (subassets: 1-168), title?, hidden? },
//     { id, type: "points", topicRef, path?, lon, lat, value?, label?, units?, color, min?, max?, ... },
//     { id, type: "geojson", geojson? (text) | topicRef + path?, color, opacity, label?, ... },
//     { id, type: "raster", url (https, {z}/{x}/{y} or {bbox-epsg-3857}), tileSize: 256 | 512, opacity, attribution?, ... },
//     { id, type: "field", set, variable, colormap, opacity, min?, max?, contours?, contourLevels?, ... },
//     { id, type: "vectors", set, variable, color, opacity, colormap? (coloured by the speed: min?, max?), particles, speed, ... },
//     { id, type: "radar", opacity, smooth?, snow?, ... },
//     { id, type: "flood", set, show: "depth" | "max_depth" | "arrival", opacity, minDepth (0–10 m), max?, contours?, ... } ],
//   time?: { follow: "live" | "bar" },
//   terrain?: { set, variable, exaggeration (0.1–10), hillshade? } }
//
// field and vectors draw a variable of a geo set of the slide (digitalTwin/geoSets.ts) at the time of the panel's bar;
// flood draws the depth of a set, or the greatest depth or the arrival of its <set>_max (a flood simulated by fem_runner).
//
// A new panel has no map until its editor applies one.
export const MAP_THEMES = ["light", "dark"] as const;
export const MAP_MAX_LAYERS = 20;
export const MAP_GEOJSON_MAX_LENGTH = 500_000;
const MAP_URL_MAX = 2000;
const LAYER_ID = /^[A-Za-z0-9_-]{1,40}$/;
const BASE_MAP_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const TOPIC_REF = /^[A-Za-z0-9_.-]{1,60}$/;
const PATH = /^[A-Za-z0-9_$-]+(\.[A-Za-z0-9_$-]+)*$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;
const RASTER_URL = /^https:\/\/[^\s"'<>]+$/;
const GEO_SET = /^[A-Za-z0-9_-]{1,40}$/;
const GEO_VARIABLE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
export const MAP_COLORMAPS = ["turbo", "viridis", "magma", "coolwarm", "blues", "rain", "comfort"] as const;
export const MAP_TIME_FOLLOW = ["live", "bar"] as const;
const LAYER_TYPES = ["assets", "points", "geojson", "raster", "field", "vectors", "radar", "flood"] as const;
export const FLOOD_SHOW = ["depth", "max_depth", "arrival"] as const;

export interface IMapView {
	center: [number, number];
	zoom: number;
	bearing: number;
	pitch: number;
}

export interface IMapLayer {
	id: string;
	type: (typeof LAYER_TYPES)[number];
	title?: string;
	hidden?: boolean;
	scope?: "twin" | "group" | "subassets";
	// the subassets: the hours of route drawn behind each one (docs/grafo_assets.md)
	trailHours?: number;
	topicRef?: string;
	path?: string;
	lon?: string;
	lat?: string;
	value?: string;
	label?: string;
	units?: string;
	color?: string;
	min?: number;
	max?: number;
	geojson?: string;
	opacity?: number;
	url?: string;
	tileSize?: 256 | 512;
	attribution?: string;
	set?: string;
	variable?: string;
	colormap?: (typeof MAP_COLORMAPS)[number];
	contours?: boolean;
	contourLevels?: number;
	show?: (typeof FLOOD_SHOW)[number];
	minDepth?: number;
	particles?: number;
	speed?: number;
	smooth?: boolean;
	snow?: boolean;
}

export interface IViewerMap {
	basemap?: string;
	theme: (typeof MAP_THEMES)[number];
	view: IMapView;
	layers: IMapLayer[];
	time?: { follow: (typeof MAP_TIME_FOLLOW)[number] };
	terrain?: { set: string; variable: string; exaggeration: number; hillshade?: boolean };
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isNumber = (v: unknown, low: number, high: number): v is number =>
	typeof v === "number" && Number.isFinite(v) && v >= low && v <= high;

const validateView = (raw: unknown): IMapView | string => {
	if (!isObject(raw)) return "the view must be an object {center, zoom, bearing, pitch}";
	const { center, zoom, bearing, pitch } = raw;
	if (
		!Array.isArray(center) ||
		center.length !== 2 ||
		!isNumber(center[0], -180, 180) ||
		!isNumber(center[1], -85.06, 85.06)
	) {
		return "the center of the view must be [longitude, latitude]";
	}
	if (!isNumber(zoom, 0, 22)) return "the zoom of the view must be from 0 to 22";
	if (!isNumber(bearing, -360, 360)) return "the bearing of the view must be from -360 to 360";
	if (!isNumber(pitch, 0, 85)) return "the pitch of the view must be from 0 to 85";
	return { center: [center[0], center[1]], zoom, bearing, pitch };
};

const optionalText = (raw: Record<string, unknown>, key: string, max: number, layer: IMapLayer): string | null => {
	const v = raw[key];
	if (v === undefined) return null;
	if (typeof v !== "string" || v.length > max) return `${key} must be a text of at most ${max} characters`;
	if (v.trim()) (layer as unknown as Record<string, unknown>)[key] = v.trim();
	return null;
};

const optionalPath = (raw: Record<string, unknown>, key: string, layer: IMapLayer): string | null => {
	const v = raw[key];
	if (v === undefined) return null;
	if (typeof v !== "string" || v.length > 200 || !PATH.test(v))
		return `${key} must be a field of the message (letters, digits, _ and dots)`;
	(layer as unknown as Record<string, unknown>)[key] = v;
	return null;
};

const validateLayer = (raw: unknown, used: Set<string>): IMapLayer | string => {
	if (!isObject(raw)) return "a layer must be an object";
	if (typeof raw.id !== "string" || !LAYER_ID.test(raw.id)) return "invalid id of a layer";
	if (used.has(raw.id)) return `repeated layer ${raw.id}`;
	const type = raw.type;
	if (!LAYER_TYPES.includes(type as IMapLayer["type"])) return `${raw.id}: unknown type of layer`;
	const layer: IMapLayer = { id: raw.id, type: type as IMapLayer["type"] };
	const problem = optionalText(raw, "title", 80, layer);
	if (problem) return `${raw.id}: ${problem}`;
	if (raw.hidden !== undefined) {
		if (typeof raw.hidden !== "boolean") return `${raw.id}: hidden must be true or false`;
		if (raw.hidden) layer.hidden = true;
	}
	if (raw.color !== undefined || (type !== "raster" && type !== "field" && type !== "radar" && type !== "flood")) {
		if (typeof raw.color !== "string" || !COLOR.test(raw.color)) return `${raw.id}: the color must be #rrggbb`;
		layer.color = raw.color;
	}
	if (
		raw.opacity !== undefined ||
		type === "geojson" ||
		type === "raster" ||
		type === "field" ||
		type === "vectors" ||
		type === "radar" ||
		type === "flood"
	) {
		if (!isNumber(raw.opacity, 0, 1)) return `${raw.id}: the opacity must be from 0 to 1`;
		layer.opacity = raw.opacity;
	}
	if (type === "assets") {
		if (raw.scope !== "twin" && raw.scope !== "group" && raw.scope !== "subassets") {
			return `${raw.id}: scope must be "twin", "group" or "subassets"`;
		}
		layer.scope = raw.scope;
		if (raw.trailHours !== undefined && raw.trailHours !== 0) {
			if (raw.scope !== "subassets") return `${raw.id}: only the subassets have a trail`;
			if (!isNumber(raw.trailHours, 1, 168)) return `${raw.id}: trailHours must be from 1 to 168`;
			layer.trailHours = raw.trailHours;
		}
	}
	if (type === "points") {
		if (typeof raw.topicRef !== "string" || !TOPIC_REF.test(raw.topicRef)) return `${raw.id}: invalid topic`;
		layer.topicRef = raw.topicRef;
		if (typeof raw.lon !== "string" || !PATH.test(raw.lon) || typeof raw.lat !== "string" || !PATH.test(raw.lat)) {
			return `${raw.id}: the fields of the longitude and the latitude are needed`;
		}
		layer.lon = raw.lon;
		layer.lat = raw.lat;
		for (const key of ["path", "value", "label"]) {
			const p = optionalPath(raw, key, layer);
			if (p) return `${raw.id}: ${p}`;
		}
		const u = optionalText(raw, "units", 20, layer);
		if (u) return `${raw.id}: ${u}`;
		if (raw.min !== undefined || raw.max !== undefined) {
			if (!isNumber(raw.min, -1e15, 1e15) || !isNumber(raw.max, -1e15, 1e15) || raw.min >= raw.max) {
				return `${raw.id}: the scale needs a minimum below its maximum`;
			}
			layer.min = raw.min;
			layer.max = raw.max;
		}
	}
	if (type === "geojson") {
		if (raw.topicRef !== undefined) {
			if (typeof raw.topicRef !== "string" || !TOPIC_REF.test(raw.topicRef)) return `${raw.id}: invalid topic`;
			layer.topicRef = raw.topicRef;
			const p = optionalPath(raw, "path", layer);
			if (p) return `${raw.id}: ${p}`;
		} else {
			if (typeof raw.geojson !== "string" || raw.geojson.length > MAP_GEOJSON_MAX_LENGTH) {
				return `${raw.id}: the GeoJSON must be a text of at most ${MAP_GEOJSON_MAX_LENGTH / 1000} kB`;
			}
			let parsed: unknown;
			try {
				parsed = JSON.parse(raw.geojson);
			} catch {
				return `${raw.id}: the GeoJSON is not JSON`;
			}
			if (!isObject(parsed) || typeof parsed.type !== "string") return `${raw.id}: it is not GeoJSON`;
			layer.geojson = raw.geojson;
		}
		const l = optionalText(raw, "label", 80, layer);
		if (l) return `${raw.id}: ${l}`;
	}
	if (type === "raster") {
		if (typeof raw.url !== "string" || raw.url.length > MAP_URL_MAX || !RASTER_URL.test(raw.url)) {
			return `${raw.id}: the address of the tiles must begin with https://`;
		}
		if (!raw.url.includes("{z}") && !raw.url.includes("{bbox-epsg-3857}")) {
			return `${raw.id}: the address of the tiles needs {z}, {x} and {y}, or {bbox-epsg-3857}`;
		}
		layer.url = raw.url;
		if (raw.tileSize !== 256 && raw.tileSize !== 512) return `${raw.id}: tileSize must be 256 or 512`;
		layer.tileSize = raw.tileSize;
		const a = optionalText(raw, "attribution", 300, layer);
		if (a) return `${raw.id}: ${a}`;
	}
	if (type === "field" || type === "vectors") {
		if (typeof raw.set !== "string" || !GEO_SET.test(raw.set)) return `${raw.id}: the geo set is needed`;
		if (typeof raw.variable !== "string" || !GEO_VARIABLE.test(raw.variable))
			return `${raw.id}: the variable is needed`;
		layer.set = raw.set;
		layer.variable = raw.variable;
	}
	if (type === "field" || (type === "vectors" && raw.colormap !== undefined)) {
		if (!MAP_COLORMAPS.includes(raw.colormap as (typeof MAP_COLORMAPS)[number])) {
			return `${raw.id}: the colour scale must be ${MAP_COLORMAPS.join(", ")}`;
		}
		layer.colormap = raw.colormap as (typeof MAP_COLORMAPS)[number];
		if (raw.min !== undefined || raw.max !== undefined) {
			if (!isNumber(raw.min, -1e15, 1e15) || !isNumber(raw.max, -1e15, 1e15) || raw.min >= raw.max) {
				return `${raw.id}: the scale needs a minimum below its maximum`;
			}
			layer.min = raw.min;
			layer.max = raw.max;
		}
	}
	if (type === "field") {
		if (raw.contours !== undefined) {
			if (typeof raw.contours !== "boolean") return `${raw.id}: contours must be true or false`;
			if (raw.contours) layer.contours = true;
		}
		if (raw.contourLevels !== undefined) {
			if (!Number.isInteger(raw.contourLevels) || !isNumber(raw.contourLevels, 2, 30))
				return `${raw.id}: contourLevels must be from 2 to 30`;
			layer.contourLevels = raw.contourLevels;
		}
		const u = optionalText(raw, "units", 20, layer);
		if (u) return `${raw.id}: ${u}`;
	}
	if (type === "radar") {
		for (const key of ["smooth", "snow"] as const) {
			if (raw[key] === undefined) continue;
			if (typeof raw[key] !== "boolean") return `${raw.id}: ${key} must be true or false`;
			if (raw[key]) layer[key] = true;
		}
	}
	if (type === "flood") {
		if (typeof raw.set !== "string" || !GEO_SET.test(raw.set)) return `${raw.id}: the geo set is needed`;
		layer.set = raw.set;
		if (!FLOOD_SHOW.includes(raw.show as (typeof FLOOD_SHOW)[number]))
			return `${raw.id}: show must be ${FLOOD_SHOW.join(", ")}`;
		layer.show = raw.show as (typeof FLOOD_SHOW)[number];
		if (!isNumber(raw.minDepth, 0, 10)) return `${raw.id}: minDepth must be from 0 to 10 m`;
		layer.minDepth = raw.minDepth;
		if (raw.max !== undefined) {
			if (!isNumber(raw.max, 0.01, 1000)) return `${raw.id}: the top of the scale must be from 0.01 to 1000 m`;
			layer.max = raw.max;
		}
		if (raw.contours !== undefined) {
			if (typeof raw.contours !== "boolean") return `${raw.id}: contours must be true or false`;
			if (raw.contours) layer.contours = true;
		}
	}
	if (type === "vectors") {
		if (!Number.isInteger(raw.particles) || !isNumber(raw.particles, 100, 10000))
			return `${raw.id}: particles must be from 100 to 10000`;
		if (!isNumber(raw.speed, 0.1, 10)) return `${raw.id}: the speed of the particles must be from 0.1 to 10`;
		layer.particles = raw.particles;
		layer.speed = raw.speed;
	}
	return layer;
};

export const validateMap = (raw: unknown): IViewerMap | string => {
	if (!isObject(raw)) return "map must be an object {basemap, theme, view, layers}";
	const map: IViewerMap = { theme: "light", view: { center: [0, 0], zoom: 0, bearing: 0, pitch: 0 }, layers: [] };
	if (raw.basemap !== undefined) {
		if (typeof raw.basemap !== "string" || !BASE_MAP_NAME.test(raw.basemap)) return "invalid base map";
		map.basemap = raw.basemap;
	}
	if (!MAP_THEMES.includes(raw.theme as IViewerMap["theme"])) return `the theme must be ${MAP_THEMES.join(" or ")}`;
	map.theme = raw.theme as IViewerMap["theme"];
	const view = validateView(raw.view);
	if (typeof view === "string") return view;
	map.view = view;
	if (raw.time !== undefined) {
		const follow = isObject(raw.time) ? raw.time.follow : undefined;
		if (!MAP_TIME_FOLLOW.includes(follow as (typeof MAP_TIME_FOLLOW)[number]))
			return `time.follow must be ${MAP_TIME_FOLLOW.join(" or ")}`;
		map.time = { follow: follow as (typeof MAP_TIME_FOLLOW)[number] };
	}
	if (raw.terrain !== undefined) {
		// the relief: an elevation of a geo set of the slide
		const t = raw.terrain;
		if (!isObject(t) || typeof t.set !== "string" || !GEO_SET.test(t.set))
			return "terrain.set is a geo set of the slide";
		if (typeof t.variable !== "string" || !GEO_VARIABLE.test(t.variable)) return "terrain.variable is needed";
		if (!isNumber(t.exaggeration, 0.1, 10)) return "terrain.exaggeration must be from 0.1 to 10";
		if (t.hillshade !== undefined && typeof t.hillshade !== "boolean")
			return "terrain.hillshade must be true or false";
		map.terrain = { set: t.set, variable: t.variable, exaggeration: t.exaggeration };
		if (t.hillshade) map.terrain.hillshade = true;
	}
	if (!Array.isArray(raw.layers)) return "layers must be a list";
	if (raw.layers.length > MAP_MAX_LAYERS) return `at most ${MAP_MAX_LAYERS} layers`;
	const used = new Set<string>();
	for (const item of raw.layers) {
		const layer = validateLayer(item, used);
		if (typeof layer === "string") return `map layer ${layer}`;
		used.add(layer.id);
		map.layers.push(layer);
	}
	return map;
};
