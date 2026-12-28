// The roles of a user in the groups (README, "Permissions"): Viewer < Editor < Admin. The administrators of the
// platform, of an account and of an organization are Admin of every group they manage. The groups a user administers or edits come
// with its role (groupsManaged: roleInGroup "Admin" or "Editor"); a group the user only views is not there.
export type GroupRole = "Viewer" | "Editor" | "Admin";

interface IGroupWithRole {
    id: number;
    roleInGroup?: string;
}

// the user administers some group (the group admin sections of the administrators: members, knowledge base, ML
// models, S3 storage)
// The groups are those of the organization of the session, with the role in each one: who administers another
// organization may only edit in this one. (While they are loading the sections stay: they do not blink)
export const isAdminOfSomeGroup = (groupsManaged: IGroupWithRole[]): boolean =>
    groupsManaged.length === 0 ||
    groupsManaged.some((g) => g.roleInGroup !== "Editor");

// the user administers this group (its members, hash and settings): an Editor does not; the administrators of the
// organization and platform come as Admin, and a group without a role (an older admin_api) is left to admin_api
export const canAdministerGroup = (group: IGroupWithRole | null | undefined): boolean =>
    !!group && group.roleInGroup !== "Editor" && group.roleInGroup !== "Viewer";
