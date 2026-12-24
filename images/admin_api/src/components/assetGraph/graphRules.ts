// The rules of the asset graph (docs/grafo_assets.md, §3.3 and §4): what each kind of node may contain, and the
// limits of today (a tree of "contains" edges, one level of subassets, digital twins only on root assets, control
// rooms alone, subassets of the nature of their root; folders of the group above the root assets, §18). Pure: the DAL gives the graph of the group and asks before writing. Relaxing a rule later is a
// change here (and, for several parents, dropping the unique index of the edges).

export const NODE_KINDS = ["folder", "asset", "device", "topic", "sensor"] as const;
export type NodeKind = (typeof NODE_KINDS)[number];

export const EDGE_RELATIONS = ["contains", "measures"] as const;
export type EdgeRelation = (typeof EDGE_RELATIONS)[number];

// what a node of each kind may contain
export const CONTAINS: Record<NodeKind, readonly NodeKind[]> = {
	folder: ["folder", "asset"],
	asset: ["folder", "asset", "device", "topic"],
	device: ["topic"],
	topic: ["sensor"],
	sensor: [],
};

// how many assets may be above an asset: 1, one level of subassets
export const MAX_ASSET_LEVELS = 1;

export const FOLDER_NAME_MAX = 190;

// A node as the rules see it
export interface RuleNode {
	id: number;
	kind: NodeKind;
	// the asset of an asset node: whether it has a digital twin, and whether it is a control room (a virtual asset)
	hasTwin?: boolean;
	virtual?: boolean;
	// physical (a thing in a place) or conceptual (the frame of a content, without position)
	nature?: "physical" | "conceptual";
	// a topic that a device publishes or receives (dev2*, dtm2dev): it goes under a device of its asset
	deviceTopic?: boolean;
	label: string;
}

// The graph of a group as the rules see it: its nodes and the parent of each one ("contains"; none: a root)
export interface RuleGraph {
	nodes: Map<number, RuleNode>;
	parentOf: Map<number, number>;
}

export const childrenOf = (graph: RuleGraph, id: number): number[] => {
	const children: number[] = [];
	for (const [child, parent] of graph.parentOf) if (parent === id) children.push(child);
	return children;
};

// the node and everything under it
export const subtreeOf = (graph: RuleGraph, id: number): number[] => {
	const out: number[] = [];
	const stack = [id];
	while (stack.length > 0) {
		const n = stack.pop() ;
		out.push(n);
		stack.push(...childrenOf(graph, n));
	}
	return out;
};

// the ancestors of a node, nearest first (with a parent map that may be simulated)
export const ancestorsOf = (parentOf: Map<number, number>, id: number): number[] => {
	const out: number[] = [];
	const seen = new Set<number>([id]);
	let p = parentOf.get(id);
	while (p !== undefined && !seen.has(p)) {
		out.push(p);
		seen.add(p);
		p = parentOf.get(p);
	}
	return out;
};

// the root of a node (itself if it has no parent)
export const rootOf = (parentOf: Map<number, number>, id: number): number => {
	const ancestors = ancestorsOf(parentOf, id);
	return ancestors.length === 0 ? id : ancestors[ancestors.length - 1];
};

const assetsAbove = (graph: RuleGraph, parentOf: Map<number, number>, id: number): number =>
	ancestorsOf(parentOf, id).filter((a) => graph.nodes.get(a)?.kind === "asset").length;

// the nearest asset above a node (undefined: none, a root asset or a folder of the group)
const assetAbove = (graph: RuleGraph, parentOf: Map<number, number>, id: number): RuleNode | undefined => {
	for (const a of ancestorsOf(parentOf, id)) {
		const n = graph.nodes.get(a);
		if (n?.kind === "asset") return n;
	}
	return undefined;
};

const natureOf = (n: RuleNode): string => n.nature ?? "physical";

// Why a node cannot go under a parent (null: none, the root), or null if it can
export const moveProblem = (graph: RuleGraph, nodeId: number, parentId: number | null): string | null => {
	const node = graph.nodes.get(nodeId);
	if (!node) return "The node is not in this group";
	// stage G2: the devices and sensors follow their asset (they are made from its topics and sensors); a device topic
	// may change to another device of its asset, the other topics stay under it
	if (node.kind === "device" || node.kind === "sensor") {
		return `A ${node.kind} goes with its asset: it is not moved in the graph`;
	}
	if (node.kind === "topic") {
		if (!node.deviceTopic) return "A topic of the digital twin stays under its asset";
		const parent = parentId === null ? undefined : graph.nodes.get(parentId);
		if (parent?.kind !== "device") return "A device topic goes under a device";
		const own = assetAbove(graph, graph.parentOf, nodeId);
		const target = assetAbove(graph, graph.parentOf, parent.id);
		if (!own || own.id !== target?.id) return "A device topic goes only to another device of its asset";
		return null;
	}
	if (parentId === null) {
		// a root asset, or a folder of the group (what it holds up to the first asset is of the group's level)
		if (node.kind !== "asset" && node.kind !== "folder") return "Only an asset or a folder can be at the top";
	} else {
		const parent = graph.nodes.get(parentId);
		if (!parent) return "The new parent is not in this group";
		if (parentId === nodeId) return "A node cannot contain itself";
		if (!CONTAINS[parent.kind].includes(node.kind)) {
			return `A ${parent.kind} cannot contain a ${node.kind}`;
		}
		if (subtreeOf(graph, nodeId).includes(parentId)) return `"${parent.label}" is inside "${node.label}"`;
		// control rooms: without folders nor subassets
		const parentPath = [parentId, ...ancestorsOf(graph.parentOf, parentId)];
		const virtualAbove = parentPath.map((id) => graph.nodes.get(id)).find((n) => n?.kind === "asset" && n.virtual);
		if (virtualAbove && (node.kind === "folder" || node.kind === "asset")) {
			return `The control room "${virtualAbove.label}" has no folders nor subassets`;
		}
	}
	// the graph as it would be
	const parentOf = new Map(graph.parentOf);
	if (parentId === null) parentOf.delete(nodeId);
	else parentOf.set(nodeId, parentId);
	for (const id of subtreeOf(graph, nodeId)) {
		const n = graph.nodes.get(id);
		if (n?.kind !== "asset") continue;
		const above = assetsAbove(graph, parentOf, id);
		if (above > 0 && n.virtual) {
			return `"${n.label}" is a control room: always a root asset (it may be in folders of the group)`;
		}
		if (above > MAX_ASSET_LEVELS) {
			return `"${n.label}" would be a subasset of a subasset: only one level of subassets`;
		}
		if (above > 0 && n.hasTwin) {
			return `"${n.label}" has a digital twin: only a root asset has one (delete or move its digital twin first)`;
		}
		const root = assetAbove(graph, parentOf, id);
		if (root && natureOf(root) !== natureOf(n)) {
			return `"${n.label}" is ${natureOf(n)} and "${root.label}" is ${natureOf(root)}: a subasset is of the nature of its root asset`;
		}
	}
	return null;
};

// Why a sensor cannot measure an asset (stage G2d), or null if it can: an asset of the same tree as the asset the
// sensor belongs to (its root asset and the subassets of that root), not a control room
export const measuresProblem = (graph: RuleGraph, sensorId: number, assetId: number): string | null => {
	const sensor = graph.nodes.get(sensorId);
	const asset = graph.nodes.get(assetId);
	if (sensor?.kind !== "sensor") return "The node is not a sensor";
	if (asset?.kind !== "asset") return "A sensor measures an asset";
	if (asset.virtual) return `"${asset.label}" is a control room: it is measured by no sensor`;
	const own = assetAbove(graph, graph.parentOf, sensorId);
	if (!own) return "The sensor is not under an asset";
	const rootOfAsset = (id: number): number => {
		let root = id;
		for (const a of ancestorsOf(graph.parentOf, id)) if (graph.nodes.get(a)?.kind === "asset") root = a;
		return root;
	};
	if (rootOfAsset(own.id) !== rootOfAsset(assetId)) {
		return `"${sensor.label}" belongs to "${own.label}": it measures an asset of its tree (its root asset or a subasset of it)`;
	}
	return null;
};

// Why a folder cannot be created under a parent (null: a folder of the group, at the top), or null if it can
export const newFolderProblem = (graph: RuleGraph, parentId: number | null, name: string): string | null => {
	if (parentId === null) return folderNameProblem(name);
	const parent = graph.nodes.get(parentId);
	if (!parent) return "The parent is not in this group";
	if (!CONTAINS[parent.kind].includes("folder")) return `A ${parent.kind} cannot contain a folder`;
	const path = [parentId, ...ancestorsOf(graph.parentOf, parentId)];
	const virtual = path.map((id) => graph.nodes.get(id)).find((n) => n?.kind === "asset" && n.virtual);
	if (virtual) return `The control room "${virtual.label}" has no folders nor subassets`;
	return folderNameProblem(name);
};

export const folderNameProblem = (name: unknown): string | null => {
	if (typeof name !== "string" || name.trim() === "") return "The name of the folder is a text";
	if (name.trim().length > FOLDER_NAME_MAX) return `The name of the folder has at most ${FOLDER_NAME_MAX} characters`;
	return null;
};

// Whether an asset node is a subasset (an asset above it)
export const isSubasset = (graph: RuleGraph, nodeId: number): boolean => assetsAbove(graph, graph.parentOf, nodeId) > 0;

// The props a node may have: a plain object of at most 4 KB (colour, icon, order…)
export const PROPS_MAX_BYTES = 4096;
export const propsProblem = (props: unknown): string | null => {
	if (props === undefined) return null;
	if (!props || typeof props !== "object" || Array.isArray(props)) return "props is an object";
	if (JSON.stringify(props).length > PROPS_MAX_BYTES) return `props has at most ${PROPS_MAX_BYTES} bytes`;
	return null;
};
