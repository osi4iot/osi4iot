// The roles that a group makes (docs/pestanas_pipeline.md §9): what they allow, and the decisions that follow from it,
// without the database. A role starts from Viewer or from Editor and narrows it; the only thing that one of Viewer may add is
// to launch some actions of an Editor, by their name.
import type { Id } from "../../types/id";

// What it has of the tabs of a class of the pipelines (digitalTwin/pipelineForRole.ts)
export const TAB_LEVELS = ["hidden", "see", "run", "edit"] as const;
export type TabLevel = (typeof TAB_LEVELS)[number];

// What it has in the assets of a folder of the asset graph (folderAccess.ts; docs/roles_por_carpetas.md)
export const FOLDER_LEVELS = ["hidden", "see", "edit"] as const;
export type FolderLevel = (typeof FOLDER_LEVELS)[number];

export interface IRolePermissions {
	slideTags: string[] | null; // the slides that it sees, by their tag (null: all, as one that starts from Editor)
	simulators: boolean;
	chat: boolean;
	actions: string[] | null; // the actions that it launches, by their name (null: those of its base)
	femModels: boolean; // the tab FEM Models, which a Viewer only reads
	// only those that start from Editor (in the others: hidden, hidden and false)
	viewTabs: TabLevel;
	operateTabs: TabLevel;
	femModelsEdit: boolean;
	// only in some folders of the asset graph (platform.group_role_folder), and what it has in the rest of the group
	byFolders: boolean;
	restOfGroup: FolderLevel;
}

export const ROLE_BASES = ["Viewer", "Editor"] as const;
export type RoleBase = (typeof ROLE_BASES)[number];

export interface IGroupRole {
	id: Id;
	groupId: Id;
	name: string;
	description: string;
	base: RoleBase;
	permissions: IRolePermissions;
	folders: IRoleFolder[];
}

// A folder of the group with a level of its own
export interface IRoleFolder {
	nodeUid: string;
	level: FolderLevel;
}

// What a user has in a group: its role and, when it is one of the group's, what this allows
export interface IMemberRole {
	id: Id;
	name: string;
	permissions: IRolePermissions;
}

// Nobody has less than this by mistake: what a stored role does not say is not allowed
export const readPermissions = (value: unknown): IRolePermissions => {
	const p = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
	const names = (v: unknown): string[] | null =>
		v === null ? null : Array.isArray(v) ? v.filter((one): one is string => typeof one === "string") : [];
	const level = (v: unknown): TabLevel => TAB_LEVELS.find((one) => one === v) ?? "hidden";
	return {
		slideTags: names(p.slideTags),
		simulators: p.simulators === true,
		chat: p.chat === true,
		actions: names(p.actions),
		femModels: p.femModels === true,
		viewTabs: level(p.viewTabs),
		operateTabs: level(p.operateTabs),
		femModelsEdit: p.femModels === true && p.femModelsEdit === true,
		byFolders: p.byFolders === true,
		restOfGroup: FOLDER_LEVELS.find((one) => one === p.restOfGroup) ?? "hidden",
	};
};

const ROLE_NAME = /^[\p{L}\p{N}_. -]{1,40}$/u;
const STANDARD_NAMES = ["viewer", "editor", "admin"];
// as SLIDE_TAG of viewerLayoutValidation.ts, and the names of the Action nodes
const TAG = /^[\p{L}\p{N}_. -]{1,40}$/u;
const ACTION = /^[A-Za-z0-9_]{1,48}$/;
const MAX_LISTED = 200;
const MAX_FOLDERS = 1000;
const NODE_UID = /^[A-Za-z0-9_-]{1,40}$/;
const FLAGS = ["simulators", "chat", "femModels"] as const;

// A role as it comes in a request, clean, or why it is not valid
export type RoleData = Pick<IGroupRole, "name" | "description" | "base" | "permissions" | "folders">;
export const readRole = (body: unknown): RoleData | string => {
	if (typeof body !== "object" || body === null) return "The role is missing";
	const { name, description = "", base: asked = "Viewer", permissions } = body as Record<string, unknown>;
	if (typeof name !== "string" || name.trim() === "" || !ROLE_NAME.test(name.trim()))
		return "The name must have from 1 to 40 letters, digits, spaces, _ . or -";
	if (STANDARD_NAMES.includes(name.trim().toLowerCase())) return `"${name.trim()}" is one of the roles that every group has`;
	if (typeof description !== "string" || description.length > 190) return "The description must have at most 190 characters";
	const base = ROLE_BASES.find((one) => one === asked);
	if (!base) return "A role starts from Viewer or from Editor";
	if (typeof permissions !== "object" || permissions === null) return "The permissions of the role are missing";
	const p = permissions as Record<string, unknown>;
	const list = (key: "slideTags" | "actions", valid: RegExp): string[] | null | string => {
		const value = p[key];
		if (value === null) return null;
		if (!Array.isArray(value) || value.length > MAX_LISTED) return `${key} must be null or a list of at most ${MAX_LISTED}`;
		const clean: string[] = [];
		for (const one of value as unknown[]) {
			if (typeof one !== "string" || !valid.test(one.trim())) return `${key} has something that is not valid: ${JSON.stringify(one)}`;
			if (!clean.includes(one.trim())) clean.push(one.trim());
		}
		return clean;
	};
	const slideTags = list("slideTags", TAG);
	if (typeof slideTags === "string") return slideTags;
	const actions = list("actions", ACTION);
	if (typeof actions === "string") return actions;
	for (const flag of FLAGS) if (typeof p[flag] !== "boolean") return `${flag} must be true or false`;
	const ofEditor = { viewTabs: "hidden" as TabLevel, operateTabs: "hidden" as TabLevel, femModelsEdit: false };
	if (base === "Editor") {
		// (it saves the layout, which is written whole)
		if (slideTags !== null) return "A role that starts from Editor sees all the slides: slideTags must be null";
		for (const key of ["viewTabs", "operateTabs"] as const) {
			const level = TAB_LEVELS.find((one) => one === p[key]);
			if (!level) return `${key} must be ${TAB_LEVELS.join(", ")}`;
			ofEditor[key] = level;
		}
		if (typeof p.femModelsEdit !== "boolean") return "femModelsEdit must be true or false";
		if (p.femModelsEdit && !p.femModels) return "Who does not see the FEM models cannot edit them";
		ofEditor.femModelsEdit = p.femModelsEdit;
	}
	const byFolders = p.byFolders ?? false;
	if (typeof byFolders !== "boolean") return "byFolders must be true or false";
	const levels = base === "Editor" ? FOLDER_LEVELS : FOLDER_LEVELS.filter((one) => one !== "edit");
	const restOfGroup = byFolders ? levels.find((one) => one === p.restOfGroup) : "hidden";
	if (!restOfGroup) return `restOfGroup must be ${levels.join(", ")}`;
	const folders: IRoleFolder[] = [];
	if (byFolders) {
		const given: unknown = (body as Record<string, unknown>).folders ?? [];
		if (!Array.isArray(given) || given.length > MAX_FOLDERS) return `folders must be a list of at most ${MAX_FOLDERS}`;
		for (const one of given as unknown[]) {
			const { nodeUid, level: wanted } = (typeof one === "object" && one !== null ? one : {}) as Record<string, unknown>;
			const level = levels.find((l) => l === wanted);
			if (typeof nodeUid !== "string" || !NODE_UID.test(nodeUid) || !level) return `Each folder needs its nodeUid and its level: ${levels.join(", ")}`;
			if (folders.some((f) => f.nodeUid === nodeUid)) return "A folder is twice in the role";
			folders.push({ nodeUid, level });
		}
	}
	return {
		folders,
		name: name.trim(),
		description: description.trim(),
		base,
		permissions: {
			slideTags,
			simulators: p.simulators as boolean,
			chat: p.chat as boolean,
			actions,
			femModels: p.femModels as boolean,
			...ofEditor,
			byFolders,
			restOfGroup,
		},
	};
};

export const seesTag = (role: { permissions: IRolePermissions } | null | undefined, tag: string): boolean =>
	!role || role.permissions.slideTags === null || role.permissions.slideTags.includes(tag);

// The layout with only the slides that the role sees (null: it sees none, and the automatic layout neither)
export const layoutForRole = <L extends { slides: { tag: string }[] }>(
	layout: L | null,
	role: { permissions: IRolePermissions } | null | undefined
): { layout: L | null; noSlides: boolean } => {
	if (!role || role.permissions.slideTags === null) return { layout, noSlides: false };
	const slides = (layout?.slides ?? []).filter((slide) => seesTag(role, slide.tag));
	return slides.length > 0 ? { layout: { ...layout, slides } as L, noSlides: false } : { layout: null, noSlides: true };
};

// Whether the role sees a slide (its id, or the scope "slide:frame" of a model in a canvas). One that the layout does not
// have (the automatic one has no tags) is not seen by who only sees some tags
export const seesSlide = (
	layout: { slides: { id: string; tag: string }[] } | null,
	role: { permissions: IRolePermissions } | null | undefined,
	scope: string
): boolean => {
	if (!role || role.permissions.slideTags === null) return true;
	const slide = layout?.slides.find((one) => one.id === scope.split(":")[0]);
	return slide !== undefined && seesTag(role, slide.tag);
};
