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
    // asset: a real one; group / organization: a control room
    context?: string;
    // physical (a thing in a place) or conceptual (the frame of a content, without position): §18
    nature?: string;
    longitude?: number;
    latitude?: number;
    digitalTwinIds?: number[];
    isSubasset?: boolean;
    // a device, topic or sensor (stage G2: made from the topics and sensors of each asset; they go with it)
    deviceUid?: string;
    deviceDescription?: string;
    deviceDisabled?: boolean;
    deviceHasCredentials?: boolean;
    topicUid?: string;
    topicType?: string;
    topicRef?: string;
    sensorUid?: string;
    sensorRef?: string;
    sensorType?: string;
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
        const uids = [n.assetUid, n.deviceUid, n.topicUid, n.sensorUid].join(" ").toLowerCase();
        const matches = kinds.has(n.kind) && (!text || n.name.toLowerCase().includes(text) || uids.includes(text));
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

// a control room: a virtual asset of context group or organization (ControlRoomButton)
export const isControlRoomNode = (n: GraphNode | undefined): boolean =>
    n?.kind === "asset" && !!n.context && n.context !== "asset";

export const isConceptualNode = (n: GraphNode | undefined): boolean => n?.kind === "asset" && n.nature === "conceptual";

const natureOf = (n: GraphNode): string => (n.nature === "conceptual" ? "conceptual" : "physical");

// Why a node may not go under another (null: at the top, a root asset or a folder of the group), or null if it may;
// the server has the last word (admin_api graphRules.ts, moveProblem)
// the topics a device publishes or receives: they go under a device of their asset (the others, under the asset)
export const DEVICE_TOPIC_TYPES = ["dev2pdb", "dev2pdb_wt", "dev2pdb_ma", "dev2dtm", "dev2sim", "dtm2dev"];

export const isDeviceTopic = (n: GraphNode): boolean => n.kind === "topic" && DEVICE_TOPIC_TYPES.includes(n.topicType ?? "");

// the nearest asset above a node
export const assetOfNode = (graph: AssetGraph, uid: string): GraphNode | undefined =>
    ancestors(graph, uid).find((a) => a.kind === "asset");

export const dropProblem = (graph: AssetGraph, nodeUid: string, parentUid: string | null): string | null => {
    const byUid = new Map(graph.nodes.map((n) => [n.nodeUid, n]));
    const node = byUid.get(nodeUid);
    if (!node) return "The node is not in the graph";
    if (parentUid === node.parentUid) return null;
    if (node.kind === "device" || node.kind === "sensor") return `A ${node.kind} goes with its asset`;
    if (node.kind === "topic") {
        if (!isDeviceTopic(node)) return "A topic of the digital twin stays under its asset";
        const parent = parentUid === null ? undefined : byUid.get(parentUid);
        if (parent?.kind !== "device") return "A device topic goes under a device";
        const own = assetOfNode(graph, nodeUid);
        if (!own || own.nodeUid !== assetOfNode(graph, parent.nodeUid)?.nodeUid) return "A device topic goes only to another device of its asset";
        return null;
    }
    if (parentUid === null) {
        if (node.kind !== "asset" && node.kind !== "folder") return "Only an asset or a folder can be at the top";
    } else {
        const parent = byUid.get(parentUid);
        if (!parent) return "The place is not in the graph";
        if (!CONTAINS[parent.kind].includes(node.kind)) return `A ${parent.kind} cannot contain a ${node.kind}`;
        if (ancestors(graph, parentUid).some((a) => a.nodeUid === nodeUid)) return "A node cannot go inside itself";
        if ((node.kind === "asset" || node.kind === "folder") && ancestors(graph, parentUid).some(isControlRoomNode)) {
            return node.kind === "asset" ? "A control room has no subassets" : "A control room has no folders";
        }
    }
    // the graph as it would be: each asset of what moves, with the assets above it
    const parentOf = new Map(graph.nodes.map((n) => [n.nodeUid, n.parentUid]));
    parentOf.set(nodeUid, parentUid);
    const assetsAbove = (uid: string): GraphNode[] => {
        const out: GraphNode[] = [];
        const seen = new Set<string>([uid]);
        let p = parentOf.get(uid) ?? null;
        while (p && !seen.has(p)) {
            seen.add(p);
            const n = byUid.get(p);
            if (n?.kind === "asset") out.push(n);
            p = parentOf.get(p) ?? null;
        }
        return out;
    };
    const subtree: GraphNode[] = [];
    const stack = [node];
    while (stack.length > 0) {
        const n = stack.pop() as GraphNode;
        subtree.push(n);
        stack.push(...graph.nodes.filter((c) => c.parentUid === n.nodeUid));
    }
    for (const n of subtree) {
        if (n.kind !== "asset") continue;
        const above = assetsAbove(n.nodeUid);
        if (above.length === 0) continue;
        if (isControlRoomNode(n)) return "A control room is always a root asset (it may be in folders of the group)";
        if (above.length > MAX_ASSET_LEVELS) {
            return n === node ? `Only ${MAX_ASSET_LEVELS} level of subassets` : "An asset with subassets cannot be a subasset";
        }
        if ((n.digitalTwinIds?.length ?? 0) > 0) {
            return `"${n.name}" has a digital twin: only a root asset has one`;
        }
        if (natureOf(above[0]) !== natureOf(n)) {
            return `"${n.name}" is ${natureOf(n)} and "${above[0].name}" is ${natureOf(above[0])}: a subasset is of the nature of its root`;
        }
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

// The assets a sensor may measure (asset graph G2d): those of the tree of its own asset (its root asset and the
// subassets of that root), without control rooms
export const measuresCandidates = (graph: AssetGraph, sensorUid: string): GraphNode[] => {
    const own = assetOfNode(graph, sensorUid);
    if (!own) return [];
    const root = ancestors(graph, own.nodeUid).filter((a) => a.kind === "asset").pop() ?? own;
    const out: GraphNode[] = [];
    const stack = [root];
    while (stack.length > 0) {
        const n = stack.pop() as GraphNode;
        if (n.kind === "asset" && !isControlRoomNode(n)) out.push(n);
        stack.push(...graph.nodes.filter((c) => c.parentUid === n.nodeUid && (c.kind === "asset" || c.kind === "folder")));
    }
    return out.sort((a, b) => (a === root ? -1 : b === root ? 1 : a.name.localeCompare(b.name)));
};

// How many of each kind
export const countsOf = (graph: AssetGraph): Record<NodeKind, number> & { subassets: number; conceptual: number } => {
    const counts = { folder: 0, asset: 0, device: 0, topic: 0, sensor: 0, subassets: 0, conceptual: 0 };
    for (const n of graph.nodes) {
        counts[n.kind] += 1;
        if (n.kind === "asset" && n.isSubasset) counts.subassets += 1;
        if (isConceptualNode(n)) counts.conceptual += 1;
    }
    return counts;
};

// Which natures of assets are shown (the Physical / Conceptual filter): the folders and the nodes under a hidden asset
// go with it, the group folders stay when something of theirs is shown
export type NatureFilter = "all" | "physical" | "conceptual";

export const withNature = (graph: AssetGraph, nature: NatureFilter): AssetGraph => {
    if (nature === "all") return graph;
    const byUid = new Map(graph.nodes.map((n) => [n.nodeUid, n]));
    const assetOf = (n: GraphNode): GraphNode | undefined => {
        const seen = new Set<string>();
        let cur: GraphNode | undefined = n;
        while (cur && !seen.has(cur.nodeUid)) {
            if (cur.kind === "asset") return cur;
            seen.add(cur.nodeUid);
            cur = cur.parentUid ? byUid.get(cur.parentUid) : undefined;
        }
        return undefined;
    };
    const shown = new Set<string>();
    for (const n of graph.nodes) {
        const a = assetOf(n);
        if (!a || natureOf(a) !== nature) continue;
        // it and the group folders above it
        let cur: GraphNode | undefined = n;
        while (cur && !shown.has(cur.nodeUid)) {
            shown.add(cur.nodeUid);
            cur = cur.parentUid ? byUid.get(cur.parentUid) : undefined;
        }
    }
    const nodes = graph.nodes.filter((n) => shown.has(n.nodeUid));
    const edges = graph.edges.filter((e) => shown.has(e.parentUid) && shown.has(e.childUid));
    return { ...graph, nodes, edges };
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

// What can be made in a node (stage G4a, the + button and the menu of the right button), or at the top (null): what
// the rules allow (docs/grafo_assets.md §4, §22). "asset" in an asset is a subasset; in a folder, a root asset or a
// subasset by what is above it.
export type AddKind = "folder" | "asset" | "subasset" | "device" | "topic" | "sensor";

export interface AddOption {
    kind: AddKind;
    label: string;
}

const ADD_LABELS: Record<AddKind, string> = {
    folder: "Folder",
    asset: "Asset",
    subasset: "Subasset",
    device: "Device",
    topic: "Topic",
    sensor: "Sensor",
};

export const addOptions = (graph: AssetGraph, node: GraphNode | null): AddOption[] => {
    const option = (kind: AddKind): AddOption => ({ kind, label: ADD_LABELS[kind] });
    if (node === null) return [option("folder"), option("asset")];
    const above = ancestors(graph, node.nodeUid).filter((a) => a.nodeUid !== node.nodeUid);
    const assetsAbove = above.filter((a) => a.kind === "asset");
    switch (node.kind) {
        case "folder": {
            if (above.some(isControlRoomNode)) return [];
            const out = [option("folder")];
            if (assetsAbove.length === 0) out.push(option("asset"));
            else if (assetsAbove.length <= MAX_ASSET_LEVELS) out.push(option("subasset"));
            return out;
        }
        case "asset": {
            if (isControlRoomNode(node)) return [option("device"), option("topic")];
            const out = [option("folder")];
            if (assetsAbove.length < MAX_ASSET_LEVELS) out.push(option("subasset"));
            out.push(option("device"), option("topic"));
            return out;
        }
        case "device":
            return [option("topic")];
        case "topic":
            return [option("sensor")];
        default:
            return [];
    }
};
