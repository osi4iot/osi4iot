// The tabs of the pipeline of a digital twin (docs/pestanas_pipeline.md): their format, what is checked before they are
// saved, and the reading of pipelines written as one list of nodes. Without database: pipeline.ts saves them.
//
// The whole pipeline is a JSON text, "" without tabs (platform.pipeline_data, the pipelineFileData of a digital twin and
// of the file of an asset, and the .yml of the frontend):
//   { version: 2, tabs: [{ tabUid, name, class: "View" | "Operate", enabled, revision, nodes }] }
// The earlier one, a list of nodes, is read as one Operate tab named "Main".
import PipelineNodeDto from "./pipelineNode.dto";
import { nodeViewProblem } from "./pipelineNodeClasses";
import { newUid } from "../../utils/uid";

export type PipelineTabClass = "View" | "Operate";
export const PIPELINE_TAB_CLASSES: PipelineTabClass[] = ["View", "Operate"];

export interface IPipelineTab {
	tabUid: string;
	name: string;
	class: PipelineTabClass;
	enabled: boolean;
	nodes: PipelineNodeDto[];
	revision?: number;
	updatedBy?: string;
	updated?: string;
	// saved by somebody with a role by folders: pipelines only lets it reach the asset of its digital twin (docs/roles_por_carpetas.md §5.2)
	limited?: boolean;
}

// A tab as it is sent to be saved: without nodes, those saved are kept; revision is the one it was made from
export interface IPipelineTabChange {
	tabUid: string;
	name: string;
	class: PipelineTabClass;
	enabled?: boolean;
	nodes?: PipelineNodeDto[];
	revision?: number;
}

export const MAX_PIPELINE_TABS = 30;
export const MAX_TAB_NAME = 60;
export const MAIN_TAB_NAME = "Main";
const TAB_UID = /^[A-Za-z0-9_-]{1,40}$/;

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

export const mainTab = (nodes: PipelineNodeDto[]): IPipelineTab => ({
	tabUid: newUid(),
	name: MAIN_TAB_NAME,
	class: "Operate",
	enabled: true,
	nodes,
});

// The tabs of a pipeline, or null if it is none (nor the list of nodes of before)
export const parsePipelineTabs = (data: unknown): IPipelineTab[] | null => {
	let value = data;
	if (value === "" || value === null || value === undefined) return [];
	if (typeof value === "string") {
		try {
			value = JSON.parse(value);
		} catch {
			return null;
		}
	}
	if (Array.isArray(value)) return value.length > 0 ? [mainTab(value as PipelineNodeDto[])] : [];
	if (!isObject(value) || !Array.isArray(value.tabs)) return null;
	const tabs: IPipelineTab[] = [];
	for (const tab of value.tabs as unknown[]) {
		if (!isObject(tab) || !Array.isArray(tab.nodes)) return null;
		tabs.push({
			tabUid: typeof tab.tabUid === "string" && TAB_UID.test(tab.tabUid) ? tab.tabUid : newUid(),
			name: typeof tab.name === "string" ? tab.name : "",
			class: tab.class === "View" ? "View" : "Operate",
			enabled: tab.enabled !== false,
			nodes: tab.nodes as PipelineNodeDto[],
			...(typeof tab.revision === "number" ? { revision: tab.revision } : {}),
			...(tab.limited === true ? { limited: true } : {}),
		});
	}
	return tabs;
};

// The nodes of all the tabs of a pipeline, those of the disabled ones too
export const nodesOfPipeline = (data: unknown): PipelineNodeDto[] => (parsePipelineTabs(data) ?? []).flatMap((tab) => tab.nodes);

export const settingsOf = (node: PipelineNodeDto): Record<string, unknown> => {
	try {
		const settings: unknown = typeof node.settings === "string" ? JSON.parse(node.settings || "{}") : node.settings;
		return isObject(settings) ? settings : {};
	} catch {
		return {};
	}
};

// What a Viewer receives of a pipeline (README, "Permissions"), in the same format: which tabs there are and, of those that
// run, the nodes that its pages look for, with only these settings. The others may have scripts, prompts and passwords.
const VIEWER_SETTINGS = new Map<string, string[]>([
	["Listen", ["topic"]], // whether the simulators reach a View tab
	["Alarm", ["description"]], // the Alarms and Approvals pages
	["Approval", ["channel", "title"]],
]);

export const tabForViewer = (tab: IPipelineTab): IPipelineTab => ({
	...tab,
	nodes: (tab.enabled ? tab.nodes : []).flatMap(({ nodeUid, name, type, settings, ...rest }) => {
		const keys = VIEWER_SETTINGS.get(type);
		if (!keys) return [];
		const all = settingsOf({ nodeUid, name, type, settings, ...rest });
		const shown = Object.fromEntries(keys.filter((key) => key in all).map((key) => [key, all[key]]));
		return [{ nodeUid, name, type, x: 0, y: 0, numOutputs: 0, settings: JSON.stringify(shown), wires: [] as PipelineNodeDto["wires"] }];
	}),
});

export const pipelineForViewer = (data: string): string =>
	data ? JSON.stringify({ version: 2, tabs: (parsePipelineTabs(data) ?? []).map(tabForViewer) }) : "";

export const linkNameOf = (node: PipelineNodeDto): string => {
	const name = settingsOf(node).linkName;
	return typeof name === "string" ? name.trim() : "";
};

// The nodes that a View tab cannot have, in a sentence, or null
const viewTabProblem = (tab: IPipelineTab): string | null => {
	if (tab.class !== "View") return null;
	const wrong = tab.nodes.flatMap((node) => {
		const why = nodeViewProblem(node.type, settingsOf(node));
		return why === null ? [] : [`"${node.name}" (${node.type}): ${why}`];
	});
	if (wrong.length === 0) return null;
	return `The View tab "${tab.name}" cannot have ${wrong.join("; ")}. Move ${wrong.length > 1 ? "them" : "it"} to an Operate tab.`;
};

// Why some tabs cannot be the pipeline of a digital twin, or null
export const pipelineTabsProblem = (tabs: IPipelineTab[]): string | null => {
	if (tabs.length > MAX_PIPELINE_TABS) return `A pipeline has at most ${MAX_PIPELINE_TABS} tabs`;
	const uids = new Set<string>();
	const names = new Set<string>();
	const tabOfNode = new Map<string, IPipelineTab>();
	for (const tab of tabs) {
		if (!TAB_UID.test(tab.tabUid)) return `"${tab.tabUid}" is not a valid uid of a tab`;
		if (uids.has(tab.tabUid)) return `Two tabs have the uid ${tab.tabUid}`;
		uids.add(tab.tabUid);
		if (tab.name.trim() === "" || tab.name.length > MAX_TAB_NAME) return `The name of a tab has from 1 to ${MAX_TAB_NAME} characters`;
		const name = tab.name.trim().toLowerCase();
		if (names.has(name)) return `Two tabs are named "${tab.name}"`;
		names.add(name);
		if (!PIPELINE_TAB_CLASSES.includes(tab.class)) return `The class of the tab "${tab.name}" must be View or Operate`;
		for (const node of tab.nodes) {
			const other = tabOfNode.get(node.nodeUid);
			if (other) return `Two nodes have the uid ${node.nodeUid}: "${node.name}" of the tab "${tab.name}" and one of "${other.name}"`;
			tabOfNode.set(node.nodeUid, tab);
		}
	}

	// the wires stay in their tab: Link nodes join the tabs
	const linkIns = new Map<string, IPipelineTab>();
	const actions = new Map<string, IPipelineTab>();
	for (const tab of tabs) {
		for (const node of tab.nodes) {
			// a button launches an action by its name
			if (node.type === "Action") {
				const action = settingsOf(node).actionName;
				if (typeof action === "string" && action.trim() !== "") {
					const other = actions.get(action.trim());
					if (other) return `Two Action nodes are named "${action.trim()}" (tabs "${other.name}" and "${tab.name}")`;
					actions.set(action.trim(), tab);
				}
			}
			for (const wire of (node.wires ?? []).flat()) {
				const end = tabOfNode.get(wire.nodeEndUid);
				if (end && end !== tab) {
					return `A wire of the node "${node.name}" goes from the tab "${tab.name}" to "${end.name}": use Link nodes between tabs`;
				}
			}
			if (node.type === "LinkIn") {
				const link = linkNameOf(node);
				if (link === "") return `The node "${node.name}" of the tab "${tab.name}" needs the name of its link`;
				const other = linkIns.get(link);
				if (other) return `Two Link in nodes are named "${link}" (tabs "${other.name}" and "${tab.name}")`;
				linkIns.set(link, tab);
			}
		}
	}
	for (const tab of tabs) {
		for (const node of tab.nodes) {
			if (node.type !== "LinkOut") continue;
			const end = linkIns.get(linkNameOf(node));
			if (tab.class === "View" && end?.class === "Operate") {
				return `The node "${node.name}" links the View tab "${tab.name}" with the Operate tab "${end.name}": a View tab cannot start what changes the state`;
			}
		}
	}
	// what a View tab may not have, all of it at once
	const problems = tabs.map(viewTabProblem).filter((problem) => problem !== null);
	return problems.length > 0 ? problems.join(" ") : null;
};

// The nodes of all the tabs with the links as wires, to look for cycles in the whole pipeline
export const nodesWithLinks = (tabs: IPipelineTab[]): PipelineNodeDto[] => {
	const nodes = tabs.flatMap((tab) => tab.nodes);
	const linkIns = new Map(nodes.filter((node) => node.type === "LinkIn").map((node) => [linkNameOf(node), node.nodeUid]));
	return nodes.map((node) => {
		const end = node.type === "LinkOut" ? linkIns.get(linkNameOf(node)) : undefined;
		return end ? { ...node, wires: [[{ nodeEndUid: end }]] } : node;
	});
};

export interface IMergedTabs {
	tabs: IPipelineTab[];
	// the uids of the tabs whose flows change: pipelines loads only those again (a new name or place changes no flow)
	changed: string[];
	// the tabs that somebody else saved since they were read
	conflicts: IPipelineTab[];
}

// The pipeline once some of its tabs are saved, in the order of order (then those that it does not name). replace: the
// tabs sent are the whole pipeline, whatever there was.
export const mergePipelineTabs = (
	current: IPipelineTab[],
	changes: IPipelineTabChange[],
	{ deleted = [], order = [], replace = false, limited = false }: { deleted?: string[]; order?: string[]; replace?: boolean; limited?: boolean }
): IMergedTabs => {
	const before = new Map(current.map((tab) => [tab.tabUid, tab]));
	const next = new Map<string, IPipelineTab>(replace ? [] : before);
	const changed = new Set<string>();
	const conflicts: IPipelineTab[] = [];
	for (const uid of deleted) {
		if (next.delete(uid)) changed.add(uid);
	}
	if (replace) for (const uid of before.keys()) changed.add(uid);
	for (const change of changes) {
		const was = before.get(change.tabUid);
		if (!replace && was && change.revision !== undefined && was.revision !== change.revision) conflicts.push(was);
		const tab: IPipelineTab = {
			tabUid: change.tabUid,
			name: change.name.trim(),
			class: change.class,
			enabled: change.enabled !== false,
			nodes: change.nodes ?? was?.nodes ?? [],
			revision: was?.revision,
			// (who sends only its name or its place has not seen its nodes: it goes on as it was)
			limited: change.nodes ? limited : (was?.limited ?? limited),
		};
		if (
			replace ||
			!was ||
			was.class !== tab.class ||
			was.enabled !== tab.enabled ||
			(was.limited ?? false) !== tab.limited ||
			(change.nodes && JSON.stringify(was.nodes) !== JSON.stringify(tab.nodes))
		) {
			changed.add(tab.tabUid);
		}
		next.set(tab.tabUid, tab);
	}
	const place = new Map(order.map((uid, i) => [uid, i]));
	const tabs = Array.from(next.values());
	if (order.length > 0) {
		tabs.sort((a, b) => (place.get(a.tabUid) ?? order.length) - (place.get(b.tabUid) ?? order.length)); // (stable)
	}
	return { tabs, changed: Array.from(changed), conflicts };
};
