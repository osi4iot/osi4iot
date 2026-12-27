// The graph of Home → Assets graph (docs/grafo_assets.md §25): of all the groups of the user, to find an asset and open
// its digital twin. Only the groups (when there are several), the folders that hold assets, the places, the assets and
// their subassets: no devices, topics nor sensors. Pure: no React.
import type { IDigitalTwinState, ISensorState } from "../Geolocation/GeolocationContainer";
import { findOutStatus } from "../Geolocation/statusTools";
import { AssetGraph, GraphNode, ancestors, treeRows } from "../GroupAdminOptions/assetGraphModel";
import { AssetPlaces, withPlaces } from "../GroupAdminOptions/assetGraphPlaces";

export interface HomeGroup {
    id: number;
    name: string;
}

export const homeGraph = (groups: HomeGroup[], graphs: ReadonlyMap<number, AssetGraph>, places: AssetPlaces): AssetGraph => {
    const parts = groups.flatMap((group) => {
        const graph = graphs.get(group.id);
        if (!graph) return [];
        let nodes = graph.nodes.filter((n) => n.kind === "folder" || n.kind === "asset");
        // only the folders with assets, at any level
        const byUid = new Map(nodes.map((n) => [n.nodeUid, n]));
        const holds = new Set<string>();
        for (const n of nodes) {
            if (n.kind !== "asset") continue;
            for (let up: string | null | undefined = n.nodeUid; up && !holds.has(up); up = byUid.get(up)?.parentUid) holds.add(up);
        }
        nodes = nodes.filter((n) => holds.has(n.nodeUid));
        if (nodes.length === 0) return [];
        const edges = graph.edges.filter((e) => e.relation === "contains" && holds.has(e.parentUid) && holds.has(e.childUid));
        return [{ group, graph: withPlaces({ groupId: group.id, nodes, edges }, places) }];
    });
    if (parts.length <= 1) return parts[0]?.graph ?? { groupId: 0, nodes: [], edges: [] };
    const nodes: GraphNode[] = [];
    const edges: AssetGraph["edges"] = [];
    parts
        .sort((a, b) => a.group.name.localeCompare(b.group.name, undefined, { numeric: true }))
        .forEach(({ group, graph }, position) => {
            const groupUid = `group:${group.id}`;
            nodes.push({ nodeUid: groupUid, kind: "folder", name: group.name, props: {}, parentUid: null, position, group: "group" });
            for (const n of graph.nodes) {
                // (the places at the top of each group have the same uid)
                const own = (uid: string) => (uid.startsWith("place:top") ? `${groupUid}:${uid}` : uid);
                nodes.push({ ...n, nodeUid: own(n.nodeUid), parentUid: n.parentUid === null ? groupUid : own(n.parentUid) });
                if (n.parentUid === null) edges.push({ parentUid: groupUid, childUid: own(n.nodeUid), relation: "contains", position: n.position });
            }
            edges.push(
                ...graph.edges.map((e) => {
                    const own = (uid: string) => (uid.startsWith("place:top") ? `${groupUid}:${uid}` : uid);
                    return { ...e, parentUid: own(e.parentUid), childUid: own(e.childUid) };
                }),
            );
        });
    return { groupId: 0, nodes, edges };
};

// The root asset of an asset, whose digital twin is opened: a subasset has none of its own
export const rootAssetOf = (graph: AssetGraph, uid: string): GraphNode | undefined =>
    ancestors(graph, uid)
        .filter((n) => n.kind === "asset")
        .pop();

const RANK: Record<string, number> = { ok: 0, pending: 1, alerting: 2 };

// The state of each node: that of an asset or the worst of what it holds, so that an alarm is seen in a closed node
export const statusOfNodes = (graph: AssetGraph, twins: IDigitalTwinState[], sensors: ISensorState[]): Map<string, string> => {
    const byAsset = new Map<number, { twins: IDigitalTwinState[]; sensors: ISensorState[] }>();
    const of = (id: number) => {
        const had = byAsset.get(id) ?? { twins: [], sensors: [] };
        byAsset.set(id, had);
        return had;
    };
    for (const t of twins) of(Number(t.assetId)).twins.push(t);
    for (const s of sensors) of(Number(s.assetId)).sensors.push(s);
    const out = new Map<string, string>();
    const worst = (uid: string, status: string) => {
        if ((RANK[status] ?? 0) >= (RANK[out.get(uid) ?? "ok"] ?? 0)) out.set(uid, status);
    };
    // from the last row up: the children before their parent
    for (const { node } of treeRows(graph, new Set()).reverse()) {
        const states = node.assetId === undefined ? undefined : byAsset.get(Number(node.assetId));
        worst(node.nodeUid, states ? findOutStatus(states.twins, states.sensors) : "ok");
        if (node.parentUid) worst(node.parentUid, out.get(node.nodeUid) ?? "ok");
    }
    return out;
};
