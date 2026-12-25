// The subassets of the digital twin's asset on a Map panel (docs/grafo_assets.md, docs/mapas.md M8): a fleet of trucks,
// taxis or planes under the asset of its parking, company or airport. Each one where its last position says (the one
// kept in its state, then live from its geolocation sensors), at its base (its own fixed position) while it has none;
// with its icon in the colour of its folder, dimmed when it has said nothing for a while, with the trail of its route when the root asset
// keeps it. Pure: the data come from fleetApi.ts, the panel draws them (mapOverlays.ts).
import type { Feature, FeatureCollection } from "geojson";
import { colouredIcon, iconName } from "./fleetIcons";

export interface FleetAsset {
    assetUid: string;
    name: string;
    // its icon (SVG)
    icon?: string;
    // its folders, from the top
    path: string[];
    // its base (its fixed position)
    base: { lon: number; lat: number };
    // its last position and when (null: none yet)
    position: { lon: number; lat: number; at: number | null } | null;
}

export interface Fleet {
    assets: FleetAsset[];
    // by asset uid, oldest first: [lon, lat, time ms]
    trails: Record<string, [number, number, number][]>;
}

export const EMPTY_FLEET: Fleet = { assets: [], trails: {} };

// a subasset that has said nothing for this long is dimmed
export const STALE_MS = 10 * 60 * 1000;
// its base is drawn when its position is farther than this from it
export const BASE_SHOWN_METRES = 30;

export const FOLDER_COLORS = ["#2f7cf6", "#e8590c", "#2b8a3e", "#ae3ec9", "#f59f00", "#0c8599", "#d6336c", "#5c940d", "#1971c2", "#9c36b5"];

// the folder of a subasset as a key ("" at the top of the tree)
export const folderKey = (path: string[]): string => path.join(" / ");

// the folders of the fleet, in order, each with its colour (the layer's colour for the subassets at the top)
export const folderColors = (fleet: Fleet, topColor: string): Map<string, string> => {
    const keys = [...new Set(fleet.assets.map((a) => folderKey(a.path)))].sort((a, b) => a.localeCompare(b));
    const colors = new Map<string, string>();
    let i = 0;
    for (const key of keys) colors.set(key, key === "" ? topColor : FOLDER_COLORS[i++ % FOLDER_COLORS.length]);
    return colors;
};

const metres = (a: { lon: number; lat: number }, b: { lon: number; lat: number }): number => {
    const r = 6371000;
    const rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad;
    const dLon = (b.lon - a.lon) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
    return r * Math.hypot(dLat, dLon);
};

const placed = (p: { lon: number; lat: number } | null | undefined): p is { lon: number; lat: number } =>
    !!p && Number.isFinite(p.lon) && Number.isFinite(p.lat) && !(p.lon === 0 && p.lat === 0);

// The features of the fleet: a point per subasset (kind "fleet"), its base when it is away (kind "base"), and its
// trail (kind "trail"); the subassets of the hidden folders left out. icons: the names of the pictures that are ready; a
// subasset whose icon is not among them is a point without it
export const fleetFeatures = (
    fleet: Fleet,
    topColor: string,
    hidden: ReadonlySet<string>,
    now: number,
    trail: boolean,
    icons?: { has: (name: string) => boolean },
): Feature[] => {
    const colors = folderColors(fleet, topColor);
    const features: Feature[] = [];
    for (const a of fleet.assets) {
        const folder = folderKey(a.path);
        if (hidden.has(folder)) continue;
        const color = colors.get(folder) ?? topColor;
        const where = placed(a.position) ? a.position : placed(a.base) ? a.base : null;
        if (!where) continue;
        const at = a.position?.at ?? null;
        const stale = !a.position || at === null || now - at > STALE_MS;
        if (trail) {
            const points = (fleet.trails[a.assetUid] ?? []).filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
            const line = points.map((p) => [p[0], p[1]]);
            if (placed(a.position)) line.push([a.position.lon, a.position.lat]);
            if (line.length >= 2) {
                features.push({ type: "Feature", properties: { kind: "trail", color }, geometry: { type: "LineString", coordinates: line } });
            }
        }
        if (placed(a.position) && placed(a.base) && metres(a.position, a.base) > BASE_SHOWN_METRES) {
            features.push({
                type: "Feature",
                properties: { kind: "base", color, text: "" },
                geometry: { type: "Point", coordinates: [a.base.lon, a.base.lat] },
            });
        }
        const icon = a.icon && icons ? iconName(a.icon) : "";
        features.push({
            type: "Feature",
            properties: { kind: "fleet", color, stale, text: a.name, folder, ...(icon && icons?.has(icon) ? { icon: colouredIcon(icon, color) } : {}) },
            geometry: { type: "Point", coordinates: [where.lon, where.lat] },
        });
    }
    return features;
};

export const fleetCollection = (features: Feature[]): FeatureCollection => ({ type: "FeatureCollection", features });

// A live position of a subasset: the fleet with it (and its trail one point longer when the trail is drawn)
export const withLivePosition = (fleet: Fleet, assetUid: string, lon: number, lat: number, at: number, trail: boolean): Fleet => {
    let found = false;
    const assets = fleet.assets.map((a) => {
        if (a.assetUid !== assetUid) return a;
        found = true;
        return { ...a, position: { lon, lat, at } };
    });
    if (!found) return fleet;
    if (!trail) return { ...fleet, assets };
    const before = fleet.trails[assetUid] ?? [];
    const last = before[before.length - 1];
    const trails = last && last[0] === lon && last[1] === lat ? fleet.trails : { ...fleet.trails, [assetUid]: [...before, [lon, lat, at] as [number, number, number]] };
    return { assets, trails };
};

// The points of the trails older than the hours shown leave
export const trimTrails = (fleet: Fleet, hours: number, now: number): Fleet => {
    const from = now - hours * 3600 * 1000;
    const trails: Fleet["trails"] = {};
    for (const [uid, points] of Object.entries(fleet.trails)) trails[uid] = points.filter((p) => p[2] >= from);
    return { ...fleet, trails };
};
