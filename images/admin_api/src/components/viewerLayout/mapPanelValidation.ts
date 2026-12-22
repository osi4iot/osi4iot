// A Map panel of the Viewer (the frontend's Workspace/map/mapPanel.ts says the same): a base map of the platform
// (baseMap/baseMapAccess.ts) and layers over it, from bottom to top:
//
//   { basemap?, theme: "light" | "dark", view: { center: [lon, lat], zoom, bearing, pitch }, layers: [
//     { id, type: "assets", scope: "twin" | "group", color, title?, hidden? },
//     { id, type: "points", topicRef, path?, lon, lat, value?, label?, units?, color, min?, max?, ... },
//     { id, type: "geojson", geojson? (text) | topicRef + path?, color, opacity, label?, ... },
//     { id, type: "raster", url (https, {z}/{x}/{y} or {bbox-epsg-3857}), tileSize: 256 | 512, opacity, attribution?, ... } ] }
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

export interface IMapView {
	center: [number, number];
	zoom: number;
	bearing: number;
	pitch: number;
}

export interface IMapLayer {
	id: string;
	type: "assets" | "points" | "geojson" | "raster";
	title?: string;
	hidden?: boolean;
	scope?: "twin" | "group";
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
}

export interface IViewerMap {
	basemap?: string;
	theme: (typeof MAP_THEMES)[number];
	view: IMapView;
	layers: IMapLayer[];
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
	if (type !== "assets" && type !== "points" && type !== "geojson" && type !== "raster")
		return `${raw.id}: unknown type of layer`;
	const layer: IMapLayer = { id: raw.id, type };
	const problem = optionalText(raw, "title", 80, layer);
	if (problem) return `${raw.id}: ${problem}`;
	if (raw.hidden !== undefined) {
		if (typeof raw.hidden !== "boolean") return `${raw.id}: hidden must be true or false`;
		if (raw.hidden) layer.hidden = true;
	}
	if (raw.color !== undefined || type !== "raster") {
		if (typeof raw.color !== "string" || !COLOR.test(raw.color)) return `${raw.id}: the color must be #rrggbb`;
		layer.color = raw.color;
	}
	if (raw.opacity !== undefined || type === "geojson" || type === "raster") {
		if (!isNumber(raw.opacity, 0, 1)) return `${raw.id}: the opacity must be from 0 to 1`;
		layer.opacity = raw.opacity;
	}
	if (type === "assets") {
		if (raw.scope !== "twin" && raw.scope !== "group") return `${raw.id}: scope must be "twin" or "group"`;
		layer.scope = raw.scope;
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
