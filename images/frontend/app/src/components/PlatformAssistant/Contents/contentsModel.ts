// The Contents view of the home page (docs/grafo_assets.md §18.6): the conceptual assets the user can open, where
// the asset graph of each group puts them. Group → its folders → the conceptual root assets (each with its digital
// twins), and under each one its folders and subassets (without digital twin: only seen). The physical assets are on
// the map, not here. Pure: no React.
import { AssetGraph, GraphNode, byPosition, childrenIndex } from "../GroupAdminOptions/assetGraphModel";

export interface ContentsNode {
    key: string;
    kind: "group" | "folder" | "asset";
    name: string;
    assetId?: number;
    isSubasset?: boolean;
    children: ContentsNode[];
}

export interface ContentsGroup {
    id: number;
    name: string;
}

// a conceptual root asset of a group whose graph could not be read: shown at the top of its group
export interface ContentsAsset {
    id: number;
    groupId: number;
    description: string;
    assetUid: string;
    parentAssetId?: number | null;
    nature?: string;
}

const conceptual = (n: GraphNode): boolean => n.kind === "asset" && n.nature === "conceptual";

// The tree of one group from its graph: what holds conceptual assets, and nothing else
export const contentsOfGraph = (graph: AssetGraph): ContentsNode[] => {
    const index = childrenIndex(graph);
    // under a conceptual asset: its folders (with subassets in them) and its subassets
    const inside = (n: GraphNode): ContentsNode[] =>
        (index.get(n.nodeUid) ?? []).flatMap((ch): ContentsNode[] => {
            if (ch.kind === "asset") {
                return [{ key: ch.nodeUid, kind: "asset", name: ch.name, assetId: ch.assetId, isSubasset: true, children: inside(ch) }];
            }
            if (ch.kind === "folder") {
                const children = inside(ch);
                return children.length > 0 ? [{ key: ch.nodeUid, kind: "folder", name: ch.name, children }] : [];
            }
            return [];
        });
    // above the conceptual root assets: the group's folders that hold some
    const top = (n: GraphNode): ContentsNode[] => {
        if (conceptual(n)) return [{ key: n.nodeUid, kind: "asset", name: n.name, assetId: n.assetId, children: inside(n) }];
        if (n.kind !== "folder") return [];
        const children = (index.get(n.nodeUid) ?? []).flatMap(top);
        return children.length > 0 ? [{ key: n.nodeUid, kind: "folder", name: n.name, children }] : [];
    };
    return (index.get(null) ?? []).slice().sort(byPosition).flatMap(top);
};

// The whole tree: a node per group with conceptual assets (its graph when read; else its conceptual root assets)
export const buildContents = (
    groups: ContentsGroup[],
    graphs: ReadonlyMap<number, AssetGraph>,
    assets: ContentsAsset[],
): ContentsNode[] => {
    const out: ContentsNode[] = [];
    for (const group of groups) {
        const graph = graphs.get(group.id);
        const children = graph
            ? contentsOfGraph(graph)
            : assets
                  .filter((a) => a.groupId === group.id && a.nature === "conceptual" && a.parentAssetId == null)
                  .sort((a, b) => (a.description || a.assetUid).localeCompare(b.description || b.assetUid))
                  .map((a): ContentsNode => ({ key: `asset-${a.id}`, kind: "asset", name: a.description || a.assetUid, assetId: a.id, children: [] }));
        if (children.length > 0) out.push({ key: `group-${group.id}`, kind: "group", name: group.name, children });
    }
    return out;
};

export interface ContentsRow {
    node: ContentsNode;
    depth: number;
    open: boolean;
}

// The rows to show: without what is under a closed node, or (with a text) what matches and the nodes above it, open
export const contentsRows = (tree: ContentsNode[], expanded: ReadonlySet<string>, query: string): ContentsRow[] => {
    const text = query.trim().toLowerCase();
    const rows: ContentsRow[] = [];
    const matches = (n: ContentsNode): boolean => n.name.toLowerCase().includes(text) || n.children.some(matches);
    const walk = (nodes: ContentsNode[], depth: number) => {
        for (const node of nodes) {
            if (text && !matches(node)) continue;
            const open = text ? node.children.some(matches) : expanded.has(node.key);
            rows.push({ node, depth, open });
            if (open) walk(node.children, depth + 1);
        }
    };
    walk(tree, 0);
    return rows;
};
