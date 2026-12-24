// The rules of the asset graph (docs/grafo_assets.md, §3.3 and §4): what each kind of node may contain, and the
// limits of today (a tree of "contains" edges, one level of subassets, digital twins only on root assets, control
// rooms alone). Pure: the DAL gives the graph of the group and asks before writing. Relaxing a rule later is a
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

// Why a node cannot go under a parent (null: none, the root), or null if it can
export const moveProblem = (graph: RuleGraph, nodeId: number, parentId: number | null): string | null => {
	const node = graph.nodes.get(nodeId);
	if (!node) return "The node is not in this group";
	if (parentId === null) {
		if (node.kind !== "asset") return `A ${node.kind} is always inside something: only an asset can be a root`;
		return null;
	}
	const parent = graph.nodes.get(parentId);
	if (!parent) return "The new parent is not in this group";
	if (parentId === nodeId) return "A node cannot contain itself";
	if (!CONTAINS[parent.kind].includes(node.kind)) {
		return `A ${parent.kind} cannot contain a ${node.kind}`;
	}
	if (subtreeOf(graph, nodeId).includes(parentId)) return `"${parent.label}" is inside "${node.label}"`;
	// control rooms: always roots, without folders nor subassets
	if (node.kind === "asset" && node.virtual) return "A control room is always a root asset";
	const parentPath = [parentId, ...ancestorsOf(graph.parentOf, parentId)];
	const virtualAbove = parentPath.map((id) => graph.nodes.get(id)).find((n) => n?.kind === "asset" && n.virtual);
	if (virtualAbove && (node.kind === "folder" || node.kind === "asset")) {
		return `The control room "${virtualAbove.label}" has no folders nor subassets`;
	}
	// the graph as it would be
	const parentOf = new Map(graph.parentOf);
	parentOf.set(nodeId, parentId);
	for (const id of subtreeOf(graph, nodeId)) {
		const n = graph.nodes.get(id);
		if (n?.kind !== "asset") continue;
		const above = assetsAbove(graph, parentOf, id);
		if (above > MAX_ASSET_LEVELS) {
			return `"${n.label}" would be a subasset of a subasset: only one level of subassets`;
		}
		if (above > 0 && n.hasTwin) {
			return `"${n.label}" has a digital twin: only a root asset has one (delete or move its digital twin first)`;
		}
	}
	return null;
};

// Why a folder cannot be created under a parent, or null if it can
export const newFolderProblem = (graph: RuleGraph, parentId: number, name: string): string | null => {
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
