// Platform admin → Sites: what the page says of the sites, their floors and their files (docs/lugares_y_espacios.md).
// Pure: no React.
import { IBuilding } from "../TableColumns/buildingsColumns";
import { IFloor } from "../TableColumns/floorsColumns";
import { ISpace } from "../TableColumns/spaces";

export type SiteKind = IBuilding["kind"];

export interface SiteNode {
    site: IBuilding;
    floors: IFloor[];
}

export interface OrgSites {
    orgId: number;
    orgName: string;
    buildingIds: number[];
    mainBuildingId: number;
}

// what a file would change in a floor (admin_api, building_geojson/:id/check)
export interface FloorReport {
    floorNumber: number;
    isNew: boolean;
    kept: string[];
    added: string[];
    removed: { name: string; groups: string[]; assets: string[] }[];
}

export const floorLabel = (f: { floorNumber: number; name?: string | null }): string =>
    f.name ? `Floor ${f.floorNumber} · ${f.name}` : `Floor ${f.floorNumber}`;

export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

// The sites by name with their floors, the highest first (as they are one above another); with a text, those that have
// it in the name of the site, of a floor or of a space
export const sitesOf = (sites: IBuilding[], floors: IFloor[], spaces: ISpace[], search = ""): SiteNode[] => {
    const text = search.trim().toLowerCase();
    const has = (name: string | null | undefined) => (name ?? "").toLowerCase().includes(text);
    return [...sites]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((site) => {
            const own = floors.filter((f) => f.buildingId === site.id).sort((a, b) => b.floorNumber - a.floorNumber);
            if (!text || has(site.name)) return { site, floors: own };
            return { site, floors: own.filter((f) => has(floorLabel(f)) || spaces.some((s) => s.floorId === f.id && has(s.name))) };
        })
        .filter((n) => !text || has(n.site.name) || n.floors.length > 0);
};

// What a file for a new site has, or what is wrong (admin_api checks it whole)
export const fileSummary = (text: string, kind: SiteKind): { ok: boolean; text: string } => {
    let features: { properties?: Record<string, unknown> | null }[] | undefined;
    try {
        features = JSON.parse(text)?.features;
    } catch {
        return { ok: false, text: "The file is not valid JSON" };
    }
    if (!Array.isArray(features) || features.length === 0) return { ok: false, text: "The file is not a GeoJSON with features" };
    const property = (f: (typeof features)[number], key: string) =>
        String(Object.entries(f?.properties ?? {}).find(([k]) => k.toLowerCase() === key)?.[1] ?? "").toLowerCase();
    const spaces = features.filter((f) => property(f, "kind") === "space").length;
    const floors = features.filter((f) => property(f, "kind") === "floor").length;
    if (floors + spaces > 0) {
        return { ok: true, text: `The whole site: ${kind === "land" ? "its ground" : plural(floors, "floor")} and ${plural(spaces, "space")}` };
    }
    if (kind === "land") return { ok: true, text: `Its outline and ${plural(features.length - 1, "space")}` };
    return { ok: true, text: features.length === 1 ? "The outline of the building" : "The outline of the building (the first feature; the others are left out)" };
};

const names = (list: string[], max = 6): string =>
    list.length <= max ? list.join(", ") : `${list.slice(0, max).join(", ")} and ${list.length - max} more`;

// what a file changes, one line each; used: something in use goes away, to be confirmed
export const reportLines = (floors: FloorReport[], kind: SiteKind): { lines: string[]; used: boolean } => {
    const lines: string[] = [];
    let used = false;
    for (const f of floors) {
        const where = kind === "land" ? "Ground" : `Floor ${f.floorNumber}`;
        const said = [
            ...(f.isNew ? [`new, with ${plural(f.added.length, "space")}`] : []),
            ...(!f.isNew && f.kept.length ? [`${plural(f.kept.length, "space")} kept`] : []),
            ...(!f.isNew && f.added.length ? [`${f.added.length} new (${names(f.added)})`] : []),
        ];
        if (said.length || !f.removed.length) lines.push(`${where}: ${said.join(", ") || "without spaces"}`);
        const free = f.removed.filter((r) => !r.groups.length && !r.assets.length);
        if (free.length) lines.push(`${where}: ${plural(free.length, "space")} removed (${names(free.map((r) => r.name))})`);
        for (const r of f.removed.filter((x) => !free.includes(x))) {
            used = true;
            const who = [...(r.groups.length ? [`groups: ${names(r.groups)}`] : []), ...(r.assets.length ? [`assets: ${names(r.assets)}`] : [])];
            lines.push(`${where}: ${r.name} is removed and is in use (${who.join("; ")})`);
        }
    }
    return { lines, used };
};

// The colour of each space of a floor, on its plan and in its list
const SPACE_COLORS = ["#4f9dff", "#f0a04b", "#5fc98a", "#c98bf0", "#f07a8c", "#3fc6cf", "#e3c94f", "#8f9bff"];
export const spaceColor = (index: number): string => SPACE_COLORS[index % SPACE_COLORS.length];
