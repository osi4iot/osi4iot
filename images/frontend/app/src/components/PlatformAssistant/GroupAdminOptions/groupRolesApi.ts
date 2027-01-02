// The roles that a group makes (admin_api's components/groupRole, docs/pestanas_pipeline.md §9): each one starts from Viewer
// or from Editor and narrows it; one of Viewer may launch some of the actions of an Editor.
import { axiosAuth } from "../../../tools/tools";
import { getAxiosInstance } from "../../../tools/axiosIntance";
import { DOMAIN_NAME, PROTOCOL } from "../DigitalTwin3DViewer/Utils/constants";
import type { ApiAuth } from "../DigitalTwin3DViewer/Workspace/viewerLayoutApi";

// What it has of the tabs of a class of the pipelines (admin_api's digitalTwin/pipelineForRole.ts)
export type TabLevel = "hidden" | "see" | "run" | "edit";

export interface RolePermissions {
    slideTags: string[] | null; // the tags of the slides that it sees (null: all the slides)
    simulators: boolean;
    chat: boolean;
    actions: string[] | null; // the actions that it launches (null: those of its base)
    femModels: boolean;
    // only those that start from Editor (the others: hidden and false)
    viewTabs: TabLevel;
    operateTabs: TabLevel;
    femModelsEdit: boolean;
}

export interface GroupRole {
    id: Id;
    groupId: Id;
    name: string;
    description: string;
    base: "Viewer" | "Editor";
    permissions: RolePermissions;
    members: string[]; // the logins of who has it
}

export interface RoleOptions {
    tags: string[];
    actions: { name: string; description: string; minRole: string; digitalTwin: string }[];
}

// What the user has in a group: role, and the one that the group made, if any
export interface GroupAccess {
    role: "Viewer" | "Editor" | "Admin";
    groupRole: Pick<GroupRole, "id" | "name" | "permissions"> | null;
}

export type RoleBody = Pick<GroupRole, "name" | "description" | "base" | "permissions">;

const url = (path: string) => `${PROTOCOL}://${DOMAIN_NAME}/admin_api/${path}`;
const config = (auth: ApiAuth) => axiosAuth(auth.accessToken) as any;
const api = (auth: ApiAuth) => getAxiosInstance(auth.refreshToken, auth.authDispatch);

export const listGroupRoles = async (groupId: Id, auth: ApiAuth): Promise<GroupRole[]> =>
    (await api(auth).get(url(`group_roles/${groupId}`), config(auth))).data;

export const readRoleOptions = async (groupId: Id, auth: ApiAuth): Promise<RoleOptions> =>
    (await api(auth).get(url(`group_role_options/${groupId}`), config(auth))).data;

export const readGroupAccess = async (groupId: Id, auth: ApiAuth): Promise<GroupAccess> =>
    (await api(auth).get(url(`group_access/${groupId}`), config(auth))).data;

// The next ones answer what was done, to tell it
const message = (response: { data: { message: string } }): string => response.data.message;

export const saveGroupRole = async (groupId: Id, roleId: Id | null, role: RoleBody, auth: ApiAuth): Promise<string> =>
    message(
        roleId
            ? await api(auth).put(url(`group_role/${groupId}/${roleId}`), role, config(auth))
            : await api(auth).post(url(`group_role/${groupId}`), role, config(auth)),
    );

export const deleteGroupRole = async (groupId: Id, roleId: Id, auth: ApiAuth): Promise<string> =>
    message(await api(auth).delete(url(`group_role/${groupId}/${roleId}`), config(auth)));

export const copyGroupRole = async (groupId: Id, roleId: Id, toGroupId: Id, auth: ApiAuth): Promise<string> =>
    message(await api(auth).post(url(`group_role_copy/${groupId}/${roleId}`), { toGroupId }, config(auth)));
