// Tablas que la plataforma pide al servidor: URL de cada una y la preparación de los datos que antes hacía
// cada capa (XxxOptions.tsx) antes de guardarlos en PlatformAssistantContext. Las cinco capas aplicaban la
// misma preparación a la misma tabla; solo cambian los edificios y las plantas de la capa del administrador
// de cuentas, que son todos los de sus cuentas (el resto de capas ve los de sus grupos gestionados).
import { IAccount } from "../components/PlatformAssistant/AccountAdminOptions/accountModel";
import { IBuilding } from "../components/PlatformAssistant/TableColumns/buildingsColumns";
import { IFloor } from "../components/PlatformAssistant/TableColumns/floorsColumns";
import { GroupPlacesRow } from "../components/PlatformAssistant/OrganizationAdminOptions/groupPlacesModel";
import { ISpace } from "../components/PlatformAssistant/TableColumns/spaces";
import { IGlobalUser } from "../components/PlatformAssistant/TableColumns/globalUsersColumns";
import { IGroupMember } from "../components/PlatformAssistant/TableColumns/groupMemberColumns";
import { IGroup } from "../components/PlatformAssistant/TableColumns/groupsColumns";
import { IGroupManaged } from "../components/PlatformAssistant/TableColumns/groupsManagedColumns";
import { IMembershipInGroups } from "../components/PlatformAssistant/TableColumns/membershipInGroups";
import { IMembershipInOrgs } from "../components/PlatformAssistant/TableColumns/membershipInOrgs";
import { IOrgManaged } from "../components/PlatformAssistant/TableColumns/organizationsManagedColumns";
import { IOrgOfGroupsManaged } from "../components/PlatformAssistant/TableColumns/orgsOfGroupsManagedColumns";
import { IOrgUser } from "../components/PlatformAssistant/TableColumns/orgUsersColumns";
import { IRefreshToken } from "../components/PlatformAssistant/TableColumns/refreshTokensColumns";
import { ISelectOrgUser } from "../components/PlatformAssistant/TableColumns/selectOrgUsersColumns";
import { ITopic } from "../components/PlatformAssistant/TableColumns/topicsColumns";
import { IUserProfile } from "../components/PlatformAssistant/UserOptions/UserProfile";
import { IMlModel } from "../components/PlatformAssistant/TableColumns/mlModelsColumns";
import { IAsset } from "../components/PlatformAssistant/TableColumns/assetsColumns";
import { ISensor } from "../components/PlatformAssistant/TableColumns/sensorsColumns";
import { IAssetType } from "../components/PlatformAssistant/TableColumns/assetTypesColumns";
import { ISensorType } from "../components/PlatformAssistant/TableColumns/sensorTypesColumns";
import IAssetTopic from "../components/PlatformAssistant/TableColumns/assetTopics.interface";
import { IOrganization } from "../components/PlatformAssistant/TableColumns/organizationsColumns";
import IAssetS3Folder from "../components/PlatformAssistant/TableColumns/assetS3FolderColumns";
import { IDigitalTwin } from "../components/PlatformAssistant/TableColumns/digitalTwinsColumns";
import elaspsedTimeFormat from "../tools/elapsedTimeFormat";
import { getDTStorageInfo, syncDigitalTwinsLocalStorage } from "../tools/fileSystem";
import { LayerScope } from "./layerScope";

// the position of an asset that moves (kept in its state; null: none, the asset's own) and the NATS subjects of its
// geolocation sensors (the map moves its marker with their messages)
export interface IGeolocationMeasurement {
    assetUid: string;
    longitude: number | null;
    latitude: number | null;
    natsSubjects?: string[];
    [key: string]: unknown;
}

// Tipo de los datos de cada tabla
export interface TableTypes {
    selectOrgUsers: ISelectOrgUser[];
    organizations: IOrganization[];
    accounts: IAccount[];
    buildings: IBuilding[];
    floors: IFloor[];
    spaces: ISpace[];
    groupPlaces: GroupPlacesRow[];
    globalUsers: IGlobalUser[];
    refreshTokens: IRefreshToken[];
    orgsManaged: IOrgManaged[];
    orgsOfGroupsManaged: IOrgOfGroupsManaged[];
    orgsOfGroupsViewable: IOrgOfGroupsManaged[];
    orgUsers: IOrgUser[];
    groups: IGroup[];
    groupsManaged: IGroupManaged[];
    groupsViewable: IGroupManaged[];
    groupMembers: IGroupMember[];
    assetTypes: IAssetType[];
    assets: IAsset[];
    lastGeolocations: IGeolocationMeasurement[];
    assetTopics: IAssetTopic[];
    assetS3Folders: IAssetS3Folder[];
    sensorTypes: ISensorType[];
    sensors: ISensor[];
    topics: ITopic[];
    digitalTwins: IDigitalTwin[];
    mlModels: IMlModel[];
    userProfile: IUserProfile;
    orgsMembership: IMembershipInOrgs[];
    groupsMembership: IMembershipInGroups[];
}

export type TableName = keyof TableTypes;

interface TableResource<T> {
    // ruta bajo /admin_api/ (puede depender de la capa)
    path: string | ((scope: LayerScope) => string);
    // in the pages of Home and Group admin, only what is of the organization of the session (sessionOrg.ts)
    ofOrg?: boolean;
    transform?: (data: any) => T | Promise<T>;
}

const formatCreatedUpdated = <R extends { createdAtAge: string; updatedAtAge: string }>(rows: R[]) =>
    rows.map((row) => {
        row.createdAtAge = elaspsedTimeFormat(row.createdAtAge);
        row.updatedAtAge = elaspsedTimeFormat(row.updatedAtAge);
        return row;
    });

const predefinedString = <R extends { isPredefined: boolean; isPredefinedString: string }>(rows: R[]) =>
    rows.map((row) => {
        row.isPredefinedString = row.isPredefined ? "Yes" : "No";
        return row;
    });

const defaultGroupString = <R>(rows: R[]) =>
    rows.map((row: any) => {
        row.isOrgDefaultGroup = row.isOrgDefaultGroup ? "Default" : "Generic";
        return row as R;
    });

const withoutApiAdmin = <R extends { login: string }>(rows: R[]) => rows.filter((user) => user.login.slice(-9) !== "api_admin");

const globalUsersTransform = (data: IGlobalUser[]) =>
    withoutApiAdmin(data).map((user: any) => {
        user.roleInPlatform = user.isPlatformAdmin ? "Admin" : "";
        user.lastSeenAtAge = elaspsedTimeFormat(user.lastSeenAtAge);
        return user as IGlobalUser;
    });

const assetS3FoldersTransform = (assetS3Folders: IAssetS3Folder[]) => {
    for (const assetS3Folder of assetS3Folders) {
        if (assetS3Folder.lastS3Storage == null) assetS3Folder.lastS3Storage = "-";
        let numDecimals = 2;
        if (assetS3Folder.parquetTotalBytes !== 0) {
            numDecimals = Math.max(2, -Math.log10(assetS3Folder.parquetTotalBytes / 1048576) + 1);
        }
        assetS3Folder.parquetTotalMBytes = (
            assetS3Folder.parquetTotalBytes ? assetS3Folder.parquetTotalBytes / 1048576 : 0
        ).toFixed(numDecimals);
        if ((assetS3Folder.isCurrent as unknown) === true) assetS3Folder.isCurrent = "Yes";
        else if ((assetS3Folder.isCurrent as unknown) === false) assetS3Folder.isCurrent = "No";
    }
    return assetS3Folders;
};

const digitalTwinsTransform = async (digitalTwins: IDigitalTwin[]) => {
    digitalTwins.forEach((dt) => {
        dt.digitalTwinRef = `DT_${dt.digitalTwinUid}`;
        dt.numGltfFilesLocallyStored = 0;
        dt.numFemResFilesLocallyStored = 0;
    });
    await syncDigitalTwinsLocalStorage(digitalTwins);
    const dtStorageInfo = await getDTStorageInfo();
    const digitalTwinUidArray = dtStorageInfo.map((dt) => dt.digitalTwinUid);
    digitalTwins.forEach((dt) => {
        const dtIndex = digitalTwinUidArray.indexOf(dt.digitalTwinUid);
        if (dtIndex !== -1) {
            dt.numGltfFilesLocallyStored = dtStorageInfo[dtIndex].numGltfFiles;
            dt.numFemResFilesLocallyStored = dtStorageInfo[dtIndex].numFemResFiles;
        }
    });
    return digitalTwins;
};

const topicsTransform = (topics: ITopic[]) =>
    topics.map((topic: any) => {
        topic.messageSchema = JSON.stringify(topic.messageSchema ?? {});
        return topic as ITopic;
    });

const orgUsersTransform = (data: IOrgUser[]) =>
    withoutApiAdmin(data).map((user: any) => {
        user.lastSeenAtAge = elaspsedTimeFormat(user.lastSeenAtAge);
        return user as IOrgUser;
    });

export const TABLE_RESOURCES: { [K in TableName]: TableResource<TableTypes[K]> } = {
    selectOrgUsers: { path: "organization_users/user_groups_managed/", ofOrg: true, transform: withoutApiAdmin },
    accounts: { path: "accounts/user_managed/" },
    organizations: { path: "organizations" },
    buildings: {
        path: (scope) => (scope === "account" ? "buildings" : "buildings/user_groups_managed/"),
        ofOrg: true,
        transform: formatCreatedUpdated,
    },
    floors: {
        path: (scope) => (scope === "account" ? "building_floors" : "building_floors/user_groups_managed/"),
        ofOrg: true,
        transform: formatCreatedUpdated,
    },
    // the spaces of the floors (docs/lugares_y_espacios.md): those of the same organizations as the buildings
    spaces: { path: "building_spaces/user_groups_managed/", ofOrg: true },
    // the places of each group of the user (any role)
    groupPlaces: { path: "places_of_groups/user_viewable/", ofOrg: true },
    globalUsers: { path: "application/global_users", transform: globalUsersTransform },
    refreshTokens: { path: "auth/refresh_tokens", transform: formatCreatedUpdated },
    orgsManaged: { path: "organizations/user_managed/" },
    orgsOfGroupsManaged: { path: "organizations/user_groups_managed/", ofOrg: true },
    // the map and the viewer: the organizations and groups of every group the user is a member of (any role)
    orgsOfGroupsViewable: { path: "organizations/user_groups_viewable/", ofOrg: true },
    orgUsers: { path: "organization_users/user_orgs_managed/", transform: orgUsersTransform },
    groups: { path: "groups/user_managed", ofOrg: true, transform: defaultGroupString },
    groupsManaged: { path: "groups/user_managed", ofOrg: true, transform: defaultGroupString },
    groupsViewable: { path: "groups/user_viewable", ofOrg: true, transform: defaultGroupString },
    groupMembers: { path: "group_members/user_managed", ofOrg: true },
    assetTypes: { path: "asset_types/user_managed", ofOrg: true, transform: predefinedString },
    assets: { path: "assets/user_managed", ofOrg: true },
    lastGeolocations: { path: "measurement_last_of_assets_geolocation/user_managed/", ofOrg: true },
    assetTopics: { path: "asset_topics/user_managed", ofOrg: true },
    assetS3Folders: { path: "asset_s3_folders_with_history/user_managed", ofOrg: true, transform: assetS3FoldersTransform },
    sensorTypes: { path: "sensor_types/user_managed", ofOrg: true, transform: predefinedString },
    sensors: { path: "sensors/user_managed", ofOrg: true },
    topics: { path: "topics/user_managed", ofOrg: true, transform: topicsTransform },
    digitalTwins: { path: "digital_twins/user_managed", ofOrg: true, transform: digitalTwinsTransform },
    mlModels: { path: "ml_models/user_managed", ofOrg: true },
    userProfile: { path: "auth/user_profile" },
    orgsMembership: { path: "organizations/which_the_logged_user_is_user/" },
    groupsMembership: { path: "groups/which_the_logged_user_is_member/" },
};

export const INITIAL_USER_PROFILE: IUserProfile = {
    userId: 0,
    name: "",
    firstName: "",
    surname: "",
    login: "",
    email: "",
} as IUserProfile;

export const isOfSessionOrg = (name: TableName, scope: LayerScope) =>
    (scope === "home" || scope === "group") && TABLE_RESOURCES[name].ofOrg === true;

export const tablePath = (name: TableName, scope: LayerScope, orgId: number | null) => {
    const { path } = TABLE_RESOURCES[name];
    const route = typeof path === "function" ? path(scope) : path;
    return isOfSessionOrg(name, scope) ? `${route}?orgId=${orgId}` : route;
};
