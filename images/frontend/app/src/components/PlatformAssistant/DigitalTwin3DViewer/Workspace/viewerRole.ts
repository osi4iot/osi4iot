// What the role of who looks at a digital twin lets it do in the viewer (docs/pestanas_pipeline.md §9): that of the group
// that it has, or the one that an administrator looks through ("View as…"). The servers check each thing by themselves:
// this is what is shown.
import type { PipelineTabClass } from "../Pipeline/pipelineFile";
import { twinLevel, type GroupAccess, type GroupRole, type Reach, type RolePermissions, type TabLevel } from "../../GroupAdminOptions/groupRolesApi";

// A role looked through: one of the group, or a plain Viewer (without an id)
export interface ViewAsRole {
    id: Id | null;
    name: string;
    base: GroupRole["base"];
    permissions: RolePermissions | null;
}
export const VIEW_AS_VIEWER: ViewAsRole = { id: null, name: "Viewer", base: "Viewer", permissions: null };
export const viewAsOf = ({ id, name, base, permissions }: GroupRole): ViewAsRole => ({ id, name, base, permissions });

// The role as it is in a digital twin: one by folders may only see it, as a Viewer. null: it does not know of it
export const roleInTwin = (role: ViewAsRole, reach: Reach, digitalTwinId: Id): ViewAsRole | null => {
    const level = twinLevel(reach, digitalTwinId);
    if (level === "hidden") return null;
    return level === "edit" || role.base === "Viewer" ? role : { ...role, base: "Viewer" };
};

// Whether who has this access edits the digital twin, when its role starts from Editor
export const editsTwin = (access: GroupAccess | null | undefined, digitalTwinId: Id): boolean => twinLevel(access?.reach, digitalTwinId) === "edit";

export interface ViewerRole {
    name: string | null; // the role of the group, when there is one
    chat: boolean;
    simulators: boolean;
    femModels: boolean;
    // of an Editor (none of this is asked for a Viewer)
    femModelsEdit: boolean;
    tabs: Record<PipelineTabClass, TabLevel>;
}

const RANK: Record<TabLevel, number> = { hidden: 0, see: 1, run: 2, edit: 3 };
export const reaches = (role: Pick<ViewerRole, "tabs">, tabClass: PipelineTabClass, level: TabLevel): boolean => RANK[role.tabs[tabClass]] >= RANK[level];
// in the tabs of both classes
export const reachesAll = (role: Pick<ViewerRole, "tabs">, level: TabLevel): boolean => reaches(role, "View", level) && reaches(role, "Operate", level);
export const seesSomeTab = (role: Pick<ViewerRole, "tabs">): boolean => reaches(role, "View", "see") || reaches(role, "Operate", "see");

// access: undefined while it is being asked for, null when it could not be read (the servers decide then)
export const viewerRoleOf = (access: GroupAccess | null | undefined, viewAs: ViewAsRole | null, isEditor: boolean): ViewerRole => {
    const known = isEditor || access !== undefined;
    const permissions = viewAs ? viewAs.permissions : access?.groupRole?.permissions ?? null;
    return {
        name: viewAs ? viewAs.name : access?.groupRole?.name ?? null,
        chat: known && (permissions?.chat ?? true),
        simulators: permissions?.simulators ?? true,
        femModels: known && (permissions?.femModels ?? true),
        femModelsEdit: permissions?.femModelsEdit ?? true,
        tabs: { View: permissions?.viewTabs ?? "edit", Operate: permissions?.operateTabs ?? "edit" },
    };
};

// Why the role looked through could not launch an action; "" when it can
export const actionRefusal = (viewAs: ViewAsRole, action: string, minRole: string): string => {
    const actions = viewAs.permissions?.actions ?? null;
    const may = actions === null ? minRole === "Viewer" || (minRole === "Editor" && viewAs.base === "Editor") : minRole !== "Admin" && actions.includes(action);
    return may ? "" : `The role ${viewAs.name} cannot launch it`;
};
