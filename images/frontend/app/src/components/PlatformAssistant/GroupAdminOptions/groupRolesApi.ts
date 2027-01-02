// The roles that a group makes (admin_api's components/groupRole, docs/pestanas_pipeline.md §9): each one starts from Viewer
// or from Editor and narrows it; one of Viewer may launch some of the actions of an Editor.
import { axiosAuth } from "../../../tools/tools";
import { getAxiosInstance } from "../../../tools/axiosIntance";
import { DOMAIN_NAME, PROTOCOL } from "../DigitalTwin3DViewer/Utils/constants";
import type { AssetGraph } from "./assetGraphModel";
import type { ApiAuth } from "../DigitalTwin3DViewer/Workspace/viewerLayoutApi";

// What it has of the tabs of a class of the pipelines (admin_api's digitalTwin/pipelineForRole.ts)
export type TabLevel = "hidden" | "see" | "run" | "edit";

// What it has in a folder of the asset graph, and in all it holds
export type FolderLevel = "hidden" | "see" | "edit";

export interface RoleFolder {
    nodeUid: string;
    level: FolderLevel;
}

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
    // only in some folders of the asset graph, and what it has in the rest of the group (docs/roles_por_carpetas.md)
    byFolders: boolean;
    restOfGroup: FolderLevel;
}

export interface GroupRole {
    id: Id;
    groupId: Id;
    name: string;
    description: string;
    base: "Viewer" | "Editor";
    permissions: RolePermissions;
    folders: RoleFolder[];
    members: string[]; // the logins of who has it
}

export interface RoleOptions {
    tags: { tag: string; digitalTwin: string }[];
    actions: { name: string; description: string; minRole: string; digitalTwin: string }[]; // digitalTwin: the name of its asset
}

// What a role sees (and edits) of a group: all of it, or the level of each thing that is not hidden, by its id
export type Reach =
    | { all: true }
    | { all: false; rest: FolderLevel; assets: Record<string, FolderLevel>; digitalTwins: Record<string, FolderLevel>; topics: Record<string, FolderLevel>; nodes: Record<string, FolderLevel> };

// What the user has in a group: role, and the one that the group made, if any. reach: only with a role by folders
export interface GroupAccess {
    role: "Viewer" | "Editor" | "Admin";
    groupRole: Pick<GroupRole, "id" | "name" | "permissions"> | null;
    reach?: Reach;
}

export const twinLevel = (reach: Reach | undefined, digitalTwinId: Id): FolderLevel =>
    !reach || reach.all ? "edit" : (reach.digitalTwins[digitalTwinId] ?? "hidden");

export type RoleBody = Pick<GroupRole, "name" | "description" | "base" | "permissions" | "folders">;

// What was done, and what to know about it
export interface Done {
    message: string;
    warning?: string | null;
}

const url = (path: string) => `${PROTOCOL}://${DOMAIN_NAME}/admin_api/${path}`;
const config = (auth: ApiAuth) => axiosAuth(auth.accessToken) as any;
const api = (auth: ApiAuth) => getAxiosInstance(auth.refreshToken, auth.authDispatch);

export const listGroupRoles = async (groupId: Id, auth: ApiAuth): Promise<GroupRole[]> =>
    (await api(auth).get(url(`group_roles/${groupId}`), config(auth))).data;

export const readRoleOptions = async (groupId: Id, auth: ApiAuth): Promise<RoleOptions> =>
    (await api(auth).get(url(`group_role_options/${groupId}`), config(auth))).data;

export const readGroupAccess = async (groupId: Id, auth: ApiAuth): Promise<GroupAccess> =>
    (await api(auth).get(url(`group_access/${groupId}`), config(auth))).data;

export const readRoleReach = async (groupId: Id, roleId: Id, auth: ApiAuth): Promise<Reach> =>
    (await api(auth).get(url(`group_role_reach/${groupId}/${roleId}`), config(auth))).data;

// The asset graph of the group, where its folders are
export const readRoleGraph = async (groupId: Id, auth: ApiAuth): Promise<AssetGraph> =>
    (await api(auth).get(url(`asset_graph/${groupId}`), config(auth))).data;

// The next ones answer what was done, to tell it
const done = ({ data }: { data: Done }): Done => ({ message: data.message, warning: data.warning });

export const saveGroupRole = async (groupId: Id, roleId: Id | null, role: RoleBody, auth: ApiAuth): Promise<Done> =>
    done(
        roleId
            ? await api(auth).put(url(`group_role/${groupId}/${roleId}`), role, config(auth))
            : await api(auth).post(url(`group_role/${groupId}`), role, config(auth)),
    );

export const deleteGroupRole = async (groupId: Id, roleId: Id, auth: ApiAuth): Promise<Done> =>
    done(await api(auth).delete(url(`group_role/${groupId}/${roleId}`), config(auth)));

export const copyGroupRole = async (groupId: Id, roleId: Id, toGroupId: Id, auth: ApiAuth): Promise<Done> =>
    done(await api(auth).post(url(`group_role_copy/${groupId}/${roleId}`), { toGroupId }, config(auth)));
