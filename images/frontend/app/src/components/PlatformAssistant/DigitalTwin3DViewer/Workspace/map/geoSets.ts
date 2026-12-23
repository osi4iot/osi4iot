// The geo sets of a slide (docs/mapas.md §7; admin_api digitalTwin/geoSets.ts): fields on a grid at some times, that a
// pipeline saves (geo.SaveToSlide, the Weather node) and the field and vectors layers of the Map panels draw. admin_api
// gives their manifests and a presigned URL of each file; the values of a time are read from its row group in the
// bucket (in the worker of the FEM results), when it is shown. A pipeline that saves or removes a set tells the open
// viewers on dtm2sim ({"newGeoSet": {slide, name, version | removed}}), and the sets of that slide are read again.
import { useEffect, useState } from "react";
import { axiosAuth } from "../../../../../tools/tools";
import { getAxiosInstance } from "../../../../../tools/axiosIntance";
import { DOMAIN_NAME, PROTOCOL } from "../../Utils/constants";
import type { ApiAuth } from "../viewerLayoutApi";
import { readParquet } from "../../Objects/femSetReader";
import { fromUtm, parseCrs, toUtm } from "./utm";

export interface GeoGrid {
    crs: string;
    origin: [number, number];
    dx: number;
    dy: number;
    nx: number;
    ny: number;
}

export interface GeoVariable {
    name: string;
    units?: string;
    kind: "scalar" | "vector";
    components?: [string, string];
}

export interface GeoManifest {
    format: string;
    version: number;
    name: string;
    source?: string;
    issued?: string;
    attribution?: string;
    grid: GeoGrid;
    bounds: [number, number, number, number];
    // north-west, north-east, south-east, south-west (as an image of MapLibre)
    corners: [number, number][];
    times: string[];
    variables: GeoVariable[];
    path: string;
    files: { times: [number, number]; file: string; bytes: number }[];
    ranges: Record<string, [number, number]>;
    saved?: string;
}

export interface GeoSetAccess {
    manifest: GeoManifest;
    urls: Record<string, string>;
}

export interface GeoSets {
    sets: GeoSetAccess[];
    expiresAt: string;
    status: "ready" | "unreachable";
}

export interface GeoTarget {
    groupId: number;
    digitalTwinId: number;
    slide: string;
}

export const fetchGeoSets = async ({ groupId, digitalTwinId, slide }: GeoTarget, auth: ApiAuth): Promise<GeoSets> => {
    const response = await getAxiosInstance(auth.refreshToken, auth.authDispatch).get(
        `${PROTOCOL}://${DOMAIN_NAME}/admin_api/digital_twin_slide_geo_access/${groupId}/${digitalTwinId}?slide=${encodeURIComponent(slide)}`,
        axiosAuth(auth.accessToken) as any,
    );
    return response.data as GeoSets;
};

// --- Notices of the pipelines -----------------------------------------------------------------------------------------

export interface GeoNotice {
    slide: string;
    name: string;
    version?: string;
    removed?: true;
}

const NAME = /^[A-Za-z0-9_-]{1,40}$/;

// the notice of a dtm2sim message (its text); null when it is not one
export const newGeoSetOf = (message: string): GeoNotice | null => {
    if (!message.includes('"newGeoSet"')) return null;
    try {
        const { slide, name, version, removed } = JSON.parse(message)?.newGeoSet ?? {};
        if (typeof slide !== "string" || !NAME.test(slide) || typeof name !== "string" || !NAME.test(name)) return null;
        if (removed === true) return { slide, name, removed: true };
        return typeof version === "string" && /^[0-9a-f]{16}$/.test(version) ? { slide, name, version } : null;
    } catch {
        return null;
    }
};

const noticeListeners = new Set<(notice: GeoNotice) => void>();
export const announceGeoSet = (notice: GeoNotice) => noticeListeners.forEach((l) => l(notice));
export const onGeoSet = (listener: (notice: GeoNotice) => void): (() => void) => {
    noticeListeners.add(listener);
    return () => noticeListeners.delete(listener);
};

// --- The sets of a slide, kept fresh ------------------------------------------------------------------------------------

const RENEW_BEFORE_MS = 5 * 60 * 1000;
const RENEW_MIN_MS = 60 * 1000;

interface Entry {
    value: GeoSets | null;
    error: string | null;
    listeners: Set<() => void>;
    timer?: ReturnType<typeof setTimeout>;
    stop?: () => void;
}
const shared = new Map<string, Entry>();
const keyOf = (t: GeoTarget) => `${t.groupId}/${t.digitalTwinId}/${t.slide}`;

const load = (target: GeoTarget, auth: ApiAuth) => {
    const entry = shared.get(keyOf(target));
    if (!entry) return;
    clearTimeout(entry.timer);
    fetchGeoSets(target, auth)
        .then((value) => {
            if (shared.get(keyOf(target)) !== entry) return;
            entry.value = value;
            entry.error = null;
            const ends = Date.parse(value.expiresAt);
            const wait = Number.isFinite(ends) ? Math.max(RENEW_MIN_MS, ends - Date.now() - RENEW_BEFORE_MS) : 10 * RENEW_MIN_MS;
            entry.timer = setTimeout(() => load(target, auth), wait);
        })
        .catch((error: unknown) => {
            entry.error = error instanceof Error ? error.message : String(error);
            entry.timer = setTimeout(() => load(target, auth), RENEW_MIN_MS);
        })
        .finally(() => entry.listeners.forEach((l) => l()));
};

export interface GeoSetsState {
    sets: GeoSetAccess[];
    loaded: boolean;
    error: string | null;
    unreachable: boolean;
}

export const useGeoSets = (target: GeoTarget | undefined, auth: ApiAuth | undefined): GeoSetsState => {
    const [, setTick] = useState(0);
    const key = target ? keyOf(target) : "";
    useEffect(() => {
        if (!target || !auth) return;
        let entry = shared.get(key);
        const fresh = !entry;
        if (!entry) {
            entry = { value: null, error: null, listeners: new Set() };
            shared.set(key, entry);
            entry.stop = onGeoSet((notice) => {
                if (notice.slide === target.slide) load(target, auth);
            });
        }
        const listener = () => setTick((t) => t + 1);
        entry.listeners.add(listener);
        if (fresh) load(target, auth);
        else listener();
        return () => {
            entry.listeners.delete(listener);
            if (entry.listeners.size === 0) {
                clearTimeout(entry.timer);
                entry.stop?.();
                shared.delete(key);
            }
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);
    const entry = key ? shared.get(key) : undefined;
    return {
        sets: entry?.value?.sets ?? [],
        loaded: !!entry?.value || !!entry?.error,
        error: entry?.error ?? null,
        unreachable: entry?.value?.status === "unreachable",
    };
};

// --- The values of a time -----------------------------------------------------------------------------------------------

export const columnsOf = (variable: GeoVariable): string[] =>
    variable.kind === "vector" && variable.components ? [`${variable.name}.${variable.components[0]}`, `${variable.name}.${variable.components[1]}`] : [variable.name];

export const variableOf = (manifest: GeoManifest, name: string): GeoVariable | undefined => manifest.variables.find((v) => v.name === name);

// the range of a variable over all the times (a vector: of its speed, from 0)
export const rangeOf = (manifest: GeoManifest, variable: GeoVariable): [number, number] | undefined => {
    const columns = columnsOf(variable);
    const ranges = columns.map((c) => manifest.ranges[c]);
    if (ranges.some((r) => !r)) return undefined;
    if (columns.length === 1) return ranges[0];
    const most = Math.hypot(Math.max(Math.abs(ranges[0][0]), Math.abs(ranges[0][1])), Math.max(Math.abs(ranges[1][0]), Math.abs(ranges[1][1])));
    return [0, most];
};

export type ReadColumns = (request: { key: string; url: string; bytes: number; columns: string[]; rows: [number, number] }) => Promise<Record<string, unknown>>;

// the values read, by set version, variable and time (the last ones)
const MAX_CACHED = 120;
const cache = new Map<string, Promise<Float32Array[]>>();

// The values of a variable at a time of a set: one list of the cells (row by row from the south; NaN: none) per column
// (a vector: u and v)
export const readGeoTime = (access: GeoSetAccess, variable: GeoVariable, t: number, read: ReadColumns = readParquet as unknown as ReadColumns): Promise<Float32Array[]> => {
    const { manifest, urls } = access;
    const key = `${manifest.name}/${manifest.path}/${variable.name}/${t}`;
    const cached = cache.get(key);
    if (cached) {
        cache.delete(key);
        cache.set(key, cached);
        return cached;
    }
    const file = manifest.files.find((f) => t >= f.times[0] && t <= f.times[1]);
    if (!file || !urls[file.file]) return Promise.reject(new Error(`the set ${manifest.name} has no time ${t}`));
    const cells = manifest.grid.nx * manifest.grid.ny;
    const first = (t - file.times[0]) * cells;
    const columns = columnsOf(variable);
    const promise = read({ key: `${manifest.name}/${manifest.path}/${file.file}`, url: urls[file.file], bytes: file.bytes, columns, rows: [first, first + cells] }).then(
        (values) =>
            columns.map((c) => {
                const v = values[c];
                if (v instanceof Float32Array) return v;
                return Float32Array.from(Array.isArray(v) ? v : [], (x) => (typeof x === "number" ? x : NaN));
            }),
    );
    cache.set(key, promise);
    promise.catch(() => cache.delete(key));
    while (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value as string);
    return promise;
};

// --- Where a point falls in a grid --------------------------------------------------------------------------------------

// the grid's coordinates of a longitude and latitude, and back
export const gridProjection = (grid: GeoGrid): { from: (lon: number, lat: number) => [number, number]; to: (x: number, y: number) => [number, number] } => {
    const crs = parseCrs(grid.crs);
    if (!crs || !crs.utm) return { from: (lon, lat) => [lon, lat], to: (x, y) => [x, y] };
    return { from: (lon, lat) => toUtm(lon, lat, crs.zone, crs.south), to: (x, y) => fromUtm(x, y, crs.zone, crs.south) };
};

// the fractional index of a point (between the centres of the cells), or null outside the grid's edges
export const indexOf = (grid: GeoGrid, lon: number, lat: number): [number, number] | null => {
    const [x, y] = gridProjection(grid).from(lon, lat);
    const fi = (x - grid.origin[0]) / grid.dx;
    const fj = (y - grid.origin[1]) / grid.dy;
    return fi >= -0.5 && fj >= -0.5 && fi <= grid.nx - 0.5 && fj <= grid.ny - 0.5 ? [fi, fj] : null;
};

// bilinear between the centres of the four cells around a fractional index (NaN where one of them has none)
export const bilinear = (grid: GeoGrid, values: ArrayLike<number>, fi: number, fj: number): number => {
    const i = Math.min(Math.max(fi, 0), grid.nx - 1);
    const j = Math.min(Math.max(fj, 0), grid.ny - 1);
    const [i0, j0] = [Math.floor(i), Math.floor(j)];
    const [i1, j1] = [Math.min(i0 + 1, grid.nx - 1), Math.min(j0 + 1, grid.ny - 1)];
    const [ti, tj] = [i - i0, j - j0];
    const at = (a: number, b: number) => values[b * grid.nx + a];
    return (1 - tj) * ((1 - ti) * at(i0, j0) + ti * at(i1, j0)) + tj * ((1 - ti) * at(i0, j1) + ti * at(i1, j1));
};

// --- Time -----------------------------------------------------------------------------------------------------------------

// the times of some sets, together and in order (ms)
export const timelineOf = (manifests: GeoManifest[]): number[] =>
    Array.from(new Set(manifests.flatMap((m) => m.times.map((t) => Date.parse(t))).filter(Number.isFinite))).sort((a, b) => a - b);

// the index of the time of a set nearest to t (ms)
export const nearestTime = (manifest: GeoManifest, t: number): number => {
    let best = 0;
    let gap = Infinity;
    manifest.times.forEach((time, i) => {
        const d = Math.abs(Date.parse(time) - t);
        if (d < gap) [best, gap] = [i, d];
    });
    return best;
};

// whether a set has values at a time of the bar (ms): within its times and one step of them (the shortest between two);
// a set of one time (the greatest depth of a flood, a terrain) has them at any time
export const coversTime = (manifest: GeoManifest, t: number): boolean => {
    const times = manifest.times.map((x) => Date.parse(x)).filter(Number.isFinite);
    if (times.length < 2) return true;
    let step = Infinity;
    for (let k = 1; k < times.length; k++) step = Math.min(step, Math.abs(times[k] - times[k - 1]));
    const [first, last] = [Math.min(...times), Math.max(...times)];
    return t >= first - step && t <= last + step;
};

// the time of a timeline that live follows: the last one not after now (the first, when all are later)
export const liveIndex = (timeline: number[], now: number): number => {
    let index = 0;
    timeline.forEach((t, i) => {
        if (t <= now) index = i;
    });
    return index;
};
