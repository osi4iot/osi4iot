// The base maps of an account, which its groups show in the Map panels (admin_api baseMapJobs.ts, docs/mapas.md §4)
import * as Yup from "yup";
import type { IBuilding } from "../TableColumns/buildingsColumns";

// west, south, east, north (degrees)
export type Box = [number, number, number, number];

export interface AccountBaseMap {
    name: string;
    bounds: Box;
    maxZoom: number;
    // null: it is not made yet
    map: { bytes: number; tiles: number; created: string } | null;
    // null: nothing is being done with it
    job: { status: "queued" | "running" | "failed"; requested: string; stage?: string; done?: number; total?: number; error?: string } | null;
}

export const MAX_ZOOM = 15;
export const MAX_TILES = 5_000_000; // admin_api MAX_BASE_MAP_TILES

export const beingMade = (m: AccountBaseMap): boolean => m.job?.status === "queued" || m.job?.status === "running";

export const sizeText = (bytes: number): string => {
    if (bytes < 1e6) return `${Math.max(1, Math.round(bytes / 1e3))} kB`;
    return bytes < 1e9 ? `${(bytes / 1e6).toFixed(1)} MB` : `${(bytes / 1e9).toFixed(2)} GB`;
};

// what is being done with a map
export const progressText = ({ job }: AccountBaseMap): string | null => {
    if (job?.status === "queued") return "Waiting for its turn";
    if (job?.status !== "running") return null;
    if (job.stage === "tiles" && job.total) return `Downloading: ${Math.floor((100 * (job.done ?? 0)) / job.total)} % of ${sizeText(job.total)}`;
    return job.stage === "storing" ? "Storing it" : "Looking for its tiles";
};

const KM_PER_DEGREE = 111.32;

// width and height, in km
export const sizeOfBox = ([west, south, east, north]: Box): [number, number] => [
    (east - west) * KM_PER_DEGREE * Math.cos((((south + north) / 2) * Math.PI) / 180),
    (north - south) * KM_PER_DEGREE,
];

// the box of the outline of a site with a margin around it
export const boxAround = (site: Pick<IBuilding, "latitude" | "longitude" | "geoJsonData">, km: number): Box => {
    let [west, south, east, north]: Box = [site.longitude, site.latitude, site.longitude, site.latitude];
    const visit = (at: unknown): void => {
        if (!Array.isArray(at)) return;
        if (typeof at[0] !== "number" || typeof at[1] !== "number") return at.forEach(visit);
        [west, south, east, north] = [Math.min(west, at[0]), Math.min(south, at[1]), Math.max(east, at[0]), Math.max(north, at[1])];
    };
    for (const feature of site.geoJsonData?.features ?? []) if (feature.geometry && "coordinates" in feature.geometry) visit(feature.geometry.coordinates);
    const lat = km / KM_PER_DEGREE;
    const lon = lat / Math.cos((((south + north) / 2) * Math.PI) / 180);
    const round = (v: number) => Number(v.toFixed(5));
    return [round(west - lon), round(south - lat), round(east + lon), round(north + lat)];
};

// "W, S, E, N", as it is written; null if it is not a box
export const boxOf = (text: string): Box | null => {
    const parts = text.split(",").map((p) => p.trim());
    if (parts.length !== 4 || parts.some((p) => p === "")) return null;
    const [west, south, east, north] = parts.map(Number);
    const good = west >= -180 && east <= 180 && west < east && south >= -85.05 && north <= 85.05 && south < north;
    return good ? [west, south, east, north] : null;
};

// the tiles of a box up to a zoom (Web Mercator), as admin_api counts them
export const tilesOf = ([west, south, east, north]: Box, maxZoom: number): number => {
    let count = 0;
    for (let z = 0; z <= maxZoom; z++) {
        const n = 2 ** z;
        const cell = (v: number) => Math.min(n - 1, Math.max(0, Math.floor(v * n)));
        const row = (lat: number) => {
            const r = (lat * Math.PI) / 180;
            return cell((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2);
        };
        count += (cell((east + 180) / 360) - cell((west + 180) / 360) + 1) * (row(south) - row(north) + 1);
    }
    return count;
};

export interface MapInput {
    name: string;
    // the id of a site, or BOX
    area: number | typeof BOX;
    margin: number | "";
    box: string;
    maxZoom: number | "";
}
export const BOX = "box";

export const boxOfInput = (input: MapInput, sites: IBuilding[]): Box | null => {
    if (input.area === BOX) return boxOf(input.box);
    const site = sites.find((s) => s.id === Number(input.area));
    const margin = Number(input.margin);
    return site && input.margin !== "" && margin >= 0 ? boxAround(site, margin) : null;
};

export const mapSchema = (taken: string[]) =>
    Yup.object().shape({
        name: Yup.string()
            .matches(/^[a-z0-9][a-z0-9_-]{0,39}$/, "Up to 40 lowercase letters, digits, - and _; the first one, a letter or a digit")
            .notOneOf(taken, "The account already has a map with that name")
            .required("Required"),
        // (what is not asked is not checked, however it was left)
        margin: Yup.mixed().when("area", {
            is: (area: unknown) => area !== BOX,
            then: () => Yup.number().typeError("A number").min(0, "From 0 to 500 km").max(500, "From 0 to 500 km").required("Required"),
            otherwise: (s) => s.notRequired(),
        }),
        box: Yup.string().when("area", {
            is: BOX,
            then: (s) => s.required("Required").test("box", "West, south, east, north in degrees: -0.45, 39.42, -0.33, 39.51", (v) => boxOf(v ?? "") !== null),
            otherwise: (s) => s.notRequired(),
        }),
        maxZoom: Yup.number().typeError("A number").integer("A whole number").min(0, `From 0 to ${MAX_ZOOM}`).max(MAX_ZOOM, `From 0 to ${MAX_ZOOM}`).required("Required"),
    });
