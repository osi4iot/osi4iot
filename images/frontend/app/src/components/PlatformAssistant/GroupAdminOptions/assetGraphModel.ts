// The asset graph of a group as the Group admin → Asset graph page shows it (docs/grafo_assets.md): folders, assets,
// devices, topics and sensors joined by contains edges (a tree), and the sensors' measures edges to the assets they
// measure. admin_api keeps the rules (graphRules.ts); the page repeats the simple ones to say at once where a node may
// be dropped, and shows the server's reason for the rest. Pure: no React.

export const NODE_KINDS = ["folder", "asset", "device", "topic", "sensor"] as const;
export type NodeKind = (typeof NODE_KINDS)[number];

export const KIND_LABELS: Record<NodeKind, string> = {
    folder: "Folder",
    asset: "Asset",
    device: "Device",
    topic: "Topic",
    sensor: "Sensor",
};

// what each kind may contain (admin_api graphRules.ts, CONTAINS)
export const CONTAINS: Record<NodeKind, readonly NodeKind[]> = {
    folder: ["folder", "asset"],
    asset: ["folder", "asset", "device", "topic"],
    device: ["topic"],
    topic: ["sensor"],
    sensor: [],
};

// levels of subassets under a root asset (admin_api graphRules.ts, MAX_ASSET_LEVELS)
export const MAX_ASSET_LEVELS = 1;

export interface GraphNode {
    nodeUid: string;
    kind: NodeKind;
    name: string;
    props: Record<string, unknown>;
    parentUid: string | null;
    position: number;
    assetId?: number;
    assetUid?: string;
    assetType?: string;
    context?: string;
    longitude?: number;
    latitude?: number;
    digitalTwinIds?: number[];
    isSubasset?: boolean;
}

export interface GraphEdge {
    parentUid: string;
    childUid: string;
    relation: "contains" | "measures";
    position: number;
}

export interface AssetGraph {
    groupId: number;
    nodes: GraphNode[];
    edges: GraphEdge[];
}

export interface TreeRow {
    node: GraphNode;
    depth: number;
    // its folders and assets, from the top
    path: string[];
    hasChildren: boolean;
}

export const byPosition = (a: GraphNode, b: GraphNode): number => a.position - b.position || a.name.localeCompare(b.name);

export const childrenIndex = (graph: AssetGraph): Map<string | null, GraphNode[]> => {
    const index = new Map<string | null, GraphNode[]>();
    const known = new Set(graph.nodes.map((n) => n.nodeUid));
    for (const node of graph.nodes) {
        // a node whose parent is not in the answer (a tree of one root) is shown at the top
        const parent = node.parentUid && known.has(node.parentUid) ? node.parentUid : null;
        const list = index.get(parent) ?? [];
        list.push(node);
        index.set(parent, list);
    }
    for (const list of index.values()) list.sort(byPosition);
    return index;
};

// The rows of the tree, depth first, without those under a collapsed node
export const treeRows = (graph: AssetGraph, collapsed: ReadonlySet<string>): TreeRow[] => {
    const index = childrenIndex(graph);
    const rows: TreeRow[] = [];
    const walk = (parent: string | null, depth: number, path: string[]) => {
        for (const node of index.get(parent) ?? []) {
            const children = index.get(node.nodeUid) ?? [];
            rows.push({ node, depth, path, hasChildren: children.length > 0 });
            if (!collapsed.has(node.nodeUid)) walk(node.nodeUid, depth + 1, [...path, node.name]);
        }
    };
    walk(null, 0, []);
    return rows;
};

// The rows that match the text and kinds, with their ancestors (so that they are seen where they are)
export const filteredRows = (graph: AssetGraph, query: string, kinds: ReadonlySet<NodeKind>): TreeRow[] => {
    const all = treeRows(graph, new Set());
    const text = query.trim().toLowerCase();
    if (!text && kinds.size === NODE_KINDS.length) return all;
    const parentOf = new Map(graph.nodes.map((n) => [n.nodeUid, n.parentUid]));
    const keep = new Set<string>();
    for (const row of all) {
        const n = row.node;
        const matches = kinds.has(n.kind) && (!text || n.name.toLowerCase().includes(text) || (n.assetUid ?? "").toLowerCase().includes(text));
        if (!matches) continue;
        let uid: string | null | undefined = n.nodeUid;
        while (uid && !keep.has(uid)) {
            keep.add(uid);
            uid = parentOf.get(uid);
        }
    }
    return all.filter((row) => keep.has(row.node.nodeUid));
};

const ancestors = (graph: AssetGraph, uid: string | null): GraphNode[] => {
    const byUid = new Map(graph.nodes.map((n) => [n.nodeUid, n]));
    const out: GraphNode[] = [];
    const seen = new Set<string>();
    let node = uid ? byUid.get(uid) : undefined;
    while (node && !seen.has(node.nodeUid)) {
        seen.add(node.nodeUid);
        out.push(node);
        node = node.parentUid ? byUid.get(node.parentUid) : undefined;
    }
    return out;
};

// Why a node may not go under another (null: it may; the server has the last word)
export const dropProblem = (graph: AssetGraph, nodeUid: string, parentUid: string | null): string | null => {
    const byUid = new Map(graph.nodes.map((n) => [n.nodeUid, n]));
    const node = byUid.get(nodeUid);
    if (!node) return "The node is not in the graph";
    if (parentUid === null) return node.kind === "asset" ? null : "Only an asset can be at the top";
    const parent = byUid.get(parentUid);
    if (!parent) return "The place is not in the graph";
    if (parentUid === node.parentUid) return null;
    if (!CONTAINS[parent.kind].includes(node.kind)) return `A ${parent.kind} cannot contain a ${node.kind}`;
    if (ancestors(graph, parentUid).some((a) => a.nodeUid === nodeUid)) return "A node cannot go inside itself";
    if (node.kind === "asset") {
        if ((node.digitalTwinIds?.length ?? 0) > 0) return "An asset with a digital twin is a root asset: it cannot be a subasset";
        if (node.context === "virtual") return "A control room is always a root asset";
        const assetsAbove = ancestors(graph, parentUid).filter((a) => a.kind === "asset");
        if (assetsAbove.length === 0) return "An asset in a folder must be under an asset";
        if (assetsAbove.length > MAX_ASSET_LEVELS) return `Only ${MAX_ASSET_LEVELS} level of subassets`;
        const below = (uid: string): boolean =>
            graph.nodes.some((n) => n.parentUid === uid && (n.kind === "asset" || (n.kind === "folder" && below(n.nodeUid))));
        if (below(nodeUid)) return "An asset with subassets cannot be a subasset";
        if (assetsAbove.some((a) => a.context === "virtual")) return "A control room has no subassets";
    }
    if (node.kind === "folder" && ancestors(graph, parentUid).some((a) => a.kind === "asset" && a.context === "virtual")) {
        return "A control room has no folders";
    }
    return null;
};

// the colour of a node (props.color), when it has a valid one
export const colorOf = (node: GraphNode): string | null => {
    const c = node.props?.color;
    return typeof c === "string" && /^#[0-9a-fA-F]{6}$/.test(c) ? c : null;
};

// The sensors that measure an asset (measures edges) and the assets a sensor measures
export const measuresOf = (graph: AssetGraph, uid: string): { sensors: GraphNode[]; assets: GraphNode[] } => {
    const byUid = new Map(graph.nodes.map((n) => [n.nodeUid, n]));
    const edges = graph.edges.filter((e) => e.relation === "measures");
    return {
        sensors: edges.filter((e) => e.parentUid === uid).flatMap((e) => byUid.get(e.childUid) ?? []),
        assets: edges.filter((e) => e.childUid === uid).flatMap((e) => byUid.get(e.parentUid) ?? []),
    };
};

// How many of each kind
export const countsOf = (graph: AssetGraph): Record<NodeKind, number> & { subassets: number } => {
    const counts = { folder: 0, asset: 0, device: 0, topic: 0, sensor: 0, subassets: 0 };
    for (const n of graph.nodes) {
        counts[n.kind] += 1;
        if (n.kind === "asset" && n.isSubasset) counts.subassets += 1;
    }
    return counts;
};

export const GRAPH_DX = 230;
export const GRAPH_DY = 56;

// The places of the nodes in the graph view: a column per depth, the leaves one below the other and each parent in
// the middle of its children
export const graphLayout = (graph: AssetGraph): Map<string, { x: number; y: number }> => {
    const index = childrenIndex(graph);
    const places = new Map<string, { x: number; y: number }>();
    let row = 0;
    const walk = (node: GraphNode, depth: number): number => {
        const children = index.get(node.nodeUid) ?? [];
        let y: number;
        if (children.length === 0) {
            y = row * GRAPH_DY;
            row += 1;
        } else {
            const ys = children.map((c) => walk(c, depth + 1));
            y = (ys[0] + ys[ys.length - 1]) / 2;
        }
        places.set(node.nodeUid, { x: depth * GRAPH_DX, y });
        return y;
    };
    for (const root of index.get(null) ?? []) {
        walk(root, 0);
        row += 0.5;
    }
    return places;
};
