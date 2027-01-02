// The roles that a group makes (docs/pestanas_pipeline.md §9): what they allow, and the decisions that follow from it,
// without the database. A role starts from Viewer and narrows it; the only thing that it may add is to launch some actions
// of an Editor, by their name. (Those that start from Editor are of the delivery P5c.)
import type { Id } from "../../types/id";

export interface IRolePermissions {
	slideTags: string[] | null; // the slides that it sees, by their tag (null: all)
	simulators: boolean;
	chat: boolean;
	actions: string[] | null; // the actions that it launches, by their name (null: those of a Viewer)
	femModels: boolean; // the tab FEM Models, which a Viewer only reads
}

export type RoleBase = "Viewer";

export interface IGroupRole {
	id: Id;
	groupId: Id;
	name: string;
	description: string;
	base: RoleBase;
	permissions: IRolePermissions;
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
	return {
		slideTags: names(p.slideTags),
		simulators: p.simulators === true,
		chat: p.chat === true,
		actions: names(p.actions),
		femModels: p.femModels === true,
	};
};

const ROLE_NAME = /^[\p{L}\p{N}_. -]{1,40}$/u;
const STANDARD_NAMES = ["viewer", "editor", "admin"];
// as SLIDE_TAG of viewerLayoutValidation.ts, and the names of the Action nodes
const TAG = /^[\p{L}\p{N}_. -]{1,40}$/u;
const ACTION = /^[A-Za-z0-9_]{1,48}$/;
const MAX_LISTED = 200;
const FLAGS = ["simulators", "chat", "femModels"] as const;

// A role as it comes in a request, clean, or why it is not valid
export const readRole = (body: unknown): Pick<IGroupRole, "name" | "description" | "base" | "permissions"> | string => {
	if (typeof body !== "object" || body === null) return "The role is missing";
	const { name, description = "", base = "Viewer", permissions } = body as Record<string, unknown>;
	if (typeof name !== "string" || name.trim() === "" || !ROLE_NAME.test(name.trim()))
		return "The name must have from 1 to 40 letters, digits, spaces, _ . or -";
	if (STANDARD_NAMES.includes(name.trim().toLowerCase())) return `"${name.trim()}" is one of the roles that every group has`;
	if (typeof description !== "string" || description.length > 190) return "The description must have at most 190 characters";
	if (base !== "Viewer") return "A role can only start from Viewer";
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
	return {
		name: name.trim(),
		description: description.trim(),
		base,
		permissions: {
			slideTags,
			simulators: p.simulators as boolean,
			chat: p.chat as boolean,
			actions,
			femModels: p.femModels as boolean,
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
