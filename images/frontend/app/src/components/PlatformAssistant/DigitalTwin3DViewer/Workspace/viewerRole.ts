// What the role of who looks at a digital twin lets it do in the viewer (docs/pestanas_pipeline.md §9): that of the group
// that it has, or the one that an administrator looks through ("View as…"). The servers check each thing by themselves:
// this is what is shown.
import type { GroupAccess, GroupRole, RolePermissions } from "../../GroupAdminOptions/groupRolesApi";

// A role looked through: one of the group, or a plain Viewer (without an id)
export interface ViewAsRole {
    id: Id | null;
    name: string;
    permissions: RolePermissions | null;
}
export const VIEW_AS_VIEWER: ViewAsRole = { id: null, name: "Viewer", permissions: null };
export const viewAsOf = (role: GroupRole): ViewAsRole => ({ id: role.id, name: role.name, permissions: role.permissions });

export interface ViewerRole {
    name: string | null; // the role of the group, when there is one
    chat: boolean;
    simulators: boolean;
    femModels: boolean;
}

// access: undefined while it is being asked for, null when it could not be read (the servers decide then)
export const viewerRoleOf = (access: GroupAccess | null | undefined, viewAs: ViewAsRole | null, isEditor: boolean): ViewerRole => {
    const known = isEditor || access !== undefined;
    const permissions = viewAs ? viewAs.permissions : access?.groupRole?.permissions ?? null;
    return {
        name: viewAs ? viewAs.name : access?.groupRole?.name ?? null,
        chat: known && (permissions?.chat ?? true),
        simulators: permissions?.simulators ?? true,
        femModels: known && (permissions?.femModels ?? true),
    };
};

// Why the role looked through could not launch an action; "" when it can
export const actionRefusal = (viewAs: ViewAsRole, action: string, minRole: string): string => {
    const actions = viewAs.permissions?.actions ?? null;
    const may = actions === null ? minRole === "Viewer" : minRole !== "Admin" && actions.includes(action);
    return may ? "" : `The role ${viewAs.name} cannot launch it`;
};
