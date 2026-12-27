// The places in the asset graph (docs/grafo_assets.md §25): between each physical root asset and the folder it is in
// (or the top) the page draws where it is: its site, its floor and its space (a land has no floor: site and space).
// Only the places with some asset are drawn, in each folder those of its own assets, so a site may be in several
// folders. They are not nodes of the graph of admin_api: the place of an asset is changed in its form. Pure: no React.
import { areaOf, contains, PlaceShape } from "../../../tools/placeGeometry";
import { floorLabel } from "../PlatformAdminOptions/sitesModel";
import type { IAsset } from "../TableColumns/assetsColumns";
import type { IBuilding } from "../TableColumns/buildingsColumns";
import type { IFloor } from "../TableColumns/floorsColumns";
import type { ISpace } from "../TableColumns/spaces";
import { AssetGraph, GraphEdge, GraphNode, byPosition, isConceptualNode, isControlRoomNode } from "./assetGraphModel";

// one level of the place of an asset, from the site down
export interface PlaceLevel {
    place: "site" | "land" | "floor" | "space";
    id: number;
    name: string;
    // among its siblings: the number of a floor
    order: number;
}

export type AssetPlaces = ReadonlyMap<number, PlaceLevel[]>;

export interface PlaceTables {
    assets: IAsset[];
    sites: IBuilding[];
    floors: IFloor[];
    spaces: ISpace[];
}

const isIn = (geoJson: { features?: { geometry: unknown }[] } | null | undefined, point: number[]): boolean => {
    const outline = geoJson?.features?.[0]?.geometry;
    return !!outline && contains(outline as PlaceShape, point);
};

// Where each asset is: the floor and the space it was put in (of one that moves, those it starts from) or, for one that
// stays and has none, those of its position. An asset in no site is not in the answer.
export const placesOfAssets = ({ assets, sites, floors, spaces }: PlaceTables): AssetPlaces => {
    const siteById = new Map(sites.map((s) => [s.id, s]));
    const floorById = new Map(floors.map((f) => [f.id, f]));
    const spaceById = new Map(spaces.map((s) => [s.id, s]));
    const out = new Map<number, PlaceLevel[]>();
    for (const a of assets) {
        if (a.nature === "conceptual" || (a.context && a.context !== "asset")) continue;
        let space = a.spaceId ? spaceById.get(a.spaceId) : undefined;
        let floor = floorById.get(a.floorId ?? space?.floorId ?? -1);
        let site = floor && siteById.get(floor.buildingId);
        if (!site && a.geolocationMode !== "dynamic" && (a.latitude || a.longitude)) {
            const point = [a.longitude, a.latitude];
            site = sites.find((s) => isIn(s.geoJsonData, point));
            const own = floors.filter((f) => f.buildingId === site?.id);
            // with several floors, one above another, a position does not say which
            floor = site && own.length === 1 ? own[0] : undefined;
            space = floor
                ? spaces.filter((s) => s.floorId === floor?.id && contains(s.geometry, point)).sort((x, y) => areaOf(x.geometry) - areaOf(y.geometry))[0]
                : undefined;
        }
        if (!site) continue;
        const land = site.kind === "land";
        const levels: PlaceLevel[] = [{ place: land ? "land" : "site", id: site.id, name: site.name, order: 0 }];
        if (floor && !land) levels.push({ place: "floor", id: floor.id, name: floorLabel(floor), order: floor.floorNumber });
        if (space) levels.push({ place: "space", id: space.id, name: space.name, order: 0 });
        out.set(a.id, levels);
    }
    return out;
};

export const placeText = (levels: PlaceLevel[] | undefined): string => (levels ?? []).map((l) => l.name).join(" · ");

export const NO_PLACE_NAME = "Without a place";

const hasPlace = (n: GraphNode): boolean => n.kind === "asset" && !n.isSubasset && !isConceptualNode(n) && !isControlRoomNode(n);

export const withPlaces = (graph: AssetGraph, places: AssetPlaces): AssetGraph => {
    if (places.size === 0) return graph;
    const levelsOf = (n: GraphNode) => (n.assetId === undefined ? undefined : places.get(Number(n.assetId)));
    // the folders (null: the top) that hold an asset with a place: there, those without one are together
    const placed = new Set(graph.nodes.filter((n) => hasPlace(n) && levelsOf(n)).map((n) => n.parentUid));
    if (placed.size === 0) return graph;
    const drawn = new Map<string, GraphNode>();
    const orders = new Map<string, number>();
    const draw = (nodeUid: string, name: string, place: GraphNode["place"], parentUid: string | null, order: number): string => {
        if (!drawn.has(nodeUid)) {
            drawn.set(nodeUid, { nodeUid, kind: "folder", name, props: {}, parentUid, position: 0, group: "place", place });
            orders.set(nodeUid, order);
        }
        return nodeUid;
    };
    const moved = new Set<string>();
    const nodes = graph.nodes.map((n) => {
        if (!hasPlace(n) || !placed.has(n.parentUid)) return n;
        let uid = `place:${n.parentUid ?? "top"}`;
        let parentUid = n.parentUid;
        const levels = levelsOf(n);
        if (!levels) parentUid = draw(`${uid}:none`, NO_PLACE_NAME, "none", parentUid, 1);
        for (const l of levels ?? []) {
            uid += `:${l.place}-${l.id}`;
            parentUid = draw(uid, l.name, l.place, parentUid, l.order);
        }
        moved.add(n.nodeUid);
        return { ...n, parentUid };
    });
    // the places go before the rest of what their folder holds, by floor and by name ("Space 3" before "Space 12"),
    // and the assets of a floor out of its spaces after these
    const before = Math.min(0, ...graph.nodes.map((n) => n.position)) - drawn.size;
    [...drawn.values()]
        .sort(
            (a, b) =>
                (orders.get(a.nodeUid) ?? 0) - (orders.get(b.nodeUid) ?? 0) ||
                a.name.localeCompare(b.name, undefined, { numeric: true }) ||
                a.nodeUid.localeCompare(b.nodeUid),
        )
        .forEach((n, k) => (n.position = before + k));
    const contains = (n: GraphNode): GraphEdge => ({ parentUid: n.parentUid as string, childUid: n.nodeUid, relation: "contains", position: n.position });
    return {
        ...graph,
        nodes: [...nodes, ...drawn.values()],
        edges: [
            ...graph.edges.filter((e) => e.relation !== "contains" || !moved.has(e.childUid)),
            ...[...nodes.filter((n) => moved.has(n.nodeUid)), ...drawn.values()].filter((n) => n.parentUid !== null).map(contains),
        ],
    };
};

// The place in the graph of admin_api (move) of the sibling before or after a node, of those seen beside it: its real
// siblings may be drawn in another space. null: there is none
export const siblingPosition = (graph: AssetGraph, drawn: AssetGraph, nodeUid: string, step: -1 | 1): number | null => {
    const parentOf = (g: AssetGraph) => g.nodes.find((n) => n.nodeUid === nodeUid)?.parentUid ?? null;
    const siblings = (g: AssetGraph) => g.nodes.filter((n) => !n.group && n.parentUid === parentOf(g)).sort(byPosition);
    const seen = siblings(drawn);
    const next = seen[seen.findIndex((n) => n.nodeUid === nodeUid) + step];
    const at = next ? siblings(graph).findIndex((n) => n.nodeUid === next.nodeUid) : -1;
    return at < 0 ? null : at;
};
