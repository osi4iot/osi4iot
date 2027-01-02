// What a role of a group that starts from Editor (groupRole.ts; docs/pestanas_pipeline.md §9) has of a pipeline: one level
// for all its View tabs and another for all the Operate ones, in every digital twin of the group.
//   hidden  it does not know that the tab exists
//   see     its nodes and wires, without the keys that their settings have
//   run     also to start and stop it
//   edit    as an Editor: change, rename, delete and make tabs of this class
// Without database: the routes of the pipeline ask here.
import type { IMemberRole, TabLevel } from "../groupRole/groupRole";
import {
	IPipelineTab,
	PIPELINE_TAB_CLASSES,
	PipelineTabClass,
	parsePipelineTabs,
	tabForViewer,
} from "./pipelineTabs";
import type PipelineDto from "./pipeline.dto";

type Role = Pick<IMemberRole, "name" | "permissions"> | null | undefined;

const RANK: Record<TabLevel, number> = { hidden: 0, see: 1, run: 2, edit: 3 };

// (without a role of the group: an Editor or an Admin, for the routes that only they reach)
export const levelOfClass = (role: Role, tabClass: PipelineTabClass): TabLevel => {
	if (!role) return "edit";
	return tabClass === "View" ? role.permissions.viewTabs : role.permissions.operateTabs;
};

export const reaches = (role: Role, tabClass: PipelineTabClass, level: TabLevel): boolean =>
	RANK[levelOfClass(role, tabClass)] >= RANK[level];

// Whether it reaches this level in all the tabs, those of the other class too
export const reachesAll = (role: Role, level: TabLevel): boolean => PIPELINE_TAB_CLASSES.every((c) => reaches(role, c, level));

// ---------------------------------------------------------------- what it receives

// as secretSetting of pipelines (nodes/aiAgentTwin.go)
const SECRET = /token|passw|secret|api_?-?key|authorization|credential|private/i;
const HIDDEN = "(hidden)";

const withoutSecrets = (key: string, value: unknown): unknown => {
	if (typeof value === "string") return SECRET.test(key) && value !== "" ? HIDDEN : value;
	if (Array.isArray(value)) return value.map((one) => withoutSecrets(key, one));
	if (typeof value !== "object" || value === null) return value;
	const all = value as Record<string, unknown>;
	// a header or a field as { key: "Authorization", value: … }
	const name = [all.key, all.name].find((one) => typeof one === "string" && one !== "") as string | undefined;
	return Object.fromEntries(
		Object.entries(all).map(([k, v]) => [k, withoutSecrets(k === "value" && name !== undefined && SECRET.test(name) ? name : k, v)])
	);
};

const settingsWithoutSecrets = (settings: string): string => {
	try {
		return JSON.stringify(withoutSecrets("", typeof settings === "string" ? JSON.parse(settings || "{}") : settings));
	} catch {
		return "{}"; // (what cannot be read cannot be cleaned)
	}
};

// Its tabs, those that it only sees without their keys
export const tabsForRole = (tabs: IPipelineTab[], role: Role): IPipelineTab[] =>
	role
		? tabs
				.filter((tab) => reaches(role, tab.class, "see"))
				.map((tab) =>
					reaches(role, tab.class, "edit")
						? tab
						: { ...tab, nodes: tab.nodes.map((node) => ({ ...node, settings: settingsWithoutSecrets(node.settings) })) }
				)
		: tabs;

// The pipeline of a digital twin for the viewer: its tabs and, of the hidden ones, what the pages need (the alarms, whether
// the simulators are heard), without name and marked as hidden
export const pipelineForRole = (data: string, role: Role): string => {
	if (!role || !data) return data;
	const tabs = (parsePipelineTabs(data) ?? []).flatMap((tab) =>
		reaches(role, tab.class, "see") ? tabsForRole([tab], role) : [{ ...tabForViewer(tab), name: "", hidden: true }]
	);
	return JSON.stringify({ version: 2, tabs });
};

// ---------------------------------------------------------------- what it may do

const no = (role: Role, what: string): string => `The role "${role?.name ?? ""}" ${what}`;
const edits = (tabClass: PipelineTabClass): string => `does not edit the ${tabClass} tabs of the pipelines.`;

// Why it cannot use what takes the whole pipeline (its file, that of the asset, deleting it), or null
export const wholePipelineProblem = (role: Role): string | null =>
	reachesAll(role, "edit") ? null : no(role, "does not edit all the tabs of the pipelines, which this needs.");

// Why it cannot save these changes, or null
export const savingProblem = (role: Role, before: IPipelineTab[], data: Pick<PipelineDto, "tabs" | "deletedTabs" | "replace">): string | null => {
	if (!role || reachesAll(role, "edit")) return null;
	if (data.replace === true || !data.tabs) return wholePipelineProblem(role);
	const classOf = new Map(before.map((tab) => [tab.tabUid, tab.class]));
	// the class that a tab has and the one that it is given
	const touched = [
		...data.tabs.flatMap((tab) => [classOf.get(tab.tabUid), tab.class]),
		...(data.deletedTabs ?? []).map((uid) => classOf.get(uid)),
	];
	const refused = touched.find((tabClass) => tabClass !== undefined && !reaches(role, tabClass, "edit"));
	return refused ? no(role, edits(refused)) : null;
};

// The changes as it may send them: the order of the tabs is of who edits them all (it may not know some of them)
export const changesOfRole = <D extends Pick<PipelineDto, "tabOrder">>(role: Role, data: D): D =>
	reachesAll(role, "edit") ? data : { ...data, tabOrder: undefined };

// The tabs to start or stop ([]: the whole pipeline), or why it cannot
export const tabsToRun = (role: Role, tabs: IPipelineTab[], asked: string[] = []): string[] | string => {
	if (reachesAll(role, "run")) return asked;
	const mine = tabs.filter((tab) => reaches(role, tab.class, "run")).map((tab) => tab.tabUid);
	if (asked.length === 0) return mine.length > 0 ? mine : no(role, "does not start nor stop any tab of this pipeline.");
	return asked.every((uid) => mine.includes(uid)) ? asked : no(role, "does not start nor stop this tab.");
};
