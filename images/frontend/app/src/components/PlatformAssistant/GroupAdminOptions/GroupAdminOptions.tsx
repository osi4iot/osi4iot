import { FC, useCallback, useMemo } from "react";
import styled from "styled-components";
import Loader from "../../Tools/Loader";
import { GROUP_ADMIN_OPTIONS } from "../Utils/platformAssistantOptions";
import GroupMembersContainer from "./GroupMembersContainer";
import { GroupMembersProvider } from "../../../contexts/groupMembersOptions";
import { GroupsManagedProvider } from "../../../contexts/groupsManagedOptions";
import GroupsManagedContainer from "./GroupsManagedContainer";
import { filterBuildings } from "../../../tools/filterBuildings";
import { filterFloors } from "../../../tools/filterFloors";
import { MlModelsProvider } from "../../../contexts/mlModelsOptions";
import MlModelsContainer from "./MlModelsContainer";
import { AssetS3FolderProvider } from "../../../contexts/assetS3FolderOptions";
import AssetS3FolderContainer from "./AssetS3FolderContainer";
import KnowledgeContainer from "./KnowledgeContainer";
import AlarmHistoryContainer from "./AlarmHistoryContainer";
import ApprovalHistoryContainer from "./ApprovalHistoryContainer";
import GroupAiUsageContainer from "./GroupAiUsageContainer";
import AssetGraphContainer from "./AssetGraphContainer";
import RolesContainer from "./RolesContainer";
import TasksContainer from "./TasksContainer";
import SkillsContainer from "../Utils/SkillsContainer";
import { reloadTable, TableName, usePersistentState, useTable, useTablesPending } from "../../../state";

const ContentContainer = styled.div`
    flex: 1;
    min-height: 0;
    width: 100%;
    box-sizing: border-box;
    background-color: #202226;
    display: flex;
    flex-direction: column;
    justify-content: flex-start;
    align-items: center;
    overflow: auto;

    /* width */
    &::-webkit-scrollbar {
        width: 10px;
        height: 10px;
    }

    /* Track */
    &::-webkit-scrollbar-track {
        background: #202226;
        border-radius: 5px;
    }

    /* Handle */
    &::-webkit-scrollbar-thumb {
        background: #2c3235;
        border-radius: 5px;
    }

    /* Handle on hover */
    &::-webkit-scrollbar-thumb:hover {
        background-color: #343840;
    }

    &::-webkit-scrollbar-corner {
        /* background-color: #0c0d0f; */
        background: #202226;
    }
`;

const NoGroups = styled.p`
    margin: 40px 20px;
    color: #9aa3ad;
    font-size: 15px;
    text-align: center;
`;

// Tablas que necesita la capa: se piden al entrar (las que ya están en caché se muestran al momento)
const GROUP_ADMIN_TABLES: TableName[] = [
    "buildings",
    "floors",
    "orgsOfGroupsManaged",
    "groupsManaged",
    "assets",
    "assetTopics",
    "assetS3Folders",
    "sensors",
    "groupMembers",
    "selectOrgUsers",
    "topics",
    "digitalTwins",
    "mlModels",
];

const GroupAdminOptions: FC<{}> = () => {
    // sección abierta: la elige el menú lateral y se conserva al cambiar de capa
    const [optionToShow] = usePersistentState("group.optionToShow", GROUP_ADMIN_OPTIONS.GROUPS_MANAGED);
    const buildingsTable = useTable("buildings");
    const floorsTable = useTable("floors");
    const orgsOfGroupManagedTable = useTable("orgsOfGroupsManaged");
    const groupsManagedTable = useTable("groupsManaged");
    const assetsTable = useTable("assets");
    const assetS3FoldersTable = useTable("assetS3Folders");
    const groupMembersTable = useTable("groupMembers");
    const digitalTwinsTable = useTable("digitalTwins");
    const mlModelsTable = useTable("mlModels");
    const loading = useTablesPending(GROUP_ADMIN_TABLES);
    const buildingsFiltered = useMemo(() => filterBuildings(buildingsTable), [buildingsTable]);
    const floorsFiltered = useMemo(() => filterFloors(floorsTable), [floorsTable]);

    const refreshGroupsManaged = useCallback(() => reloadTable("groupsManaged"), []);
    const refreshAssets = useCallback(() => reloadTable("assets"), []);
    const refreshAssetS3Folders = useCallback(() => reloadTable("assetS3Folders"), []);
    const refreshGroupMembers = useCallback(() => reloadTable("groupMembers"), []);
    const refreshMlModels = useCallback(() => reloadTable("mlModels"), []);
    const refreshBuildings = useCallback(() => reloadTable("buildings"), []);
    const refreshFloors = useCallback(() => reloadTable("floors"), []);


    return (
        <>
            <ContentContainer>
                {loading ? (
                    <Loader />
                ) : groupsManagedTable.length === 0 ? (
                    <NoGroups>You neither administer nor edit any group of this organization.</NoGroups>
                ) : (
                    <>
                        {optionToShow === GROUP_ADMIN_OPTIONS.GROUPS_MANAGED && (
                            <GroupsManagedProvider>
                                <GroupsManagedContainer
                                    orgsOfGroupManaged={orgsOfGroupManagedTable}
                                    groupsManaged={groupsManagedTable}
                                    buildingsFiltered={buildingsFiltered}
                                    floorsFiltered={floorsFiltered}
                                    refreshGroupsManaged={refreshGroupsManaged}
                                    refreshGroupMembers={refreshGroupMembers}
                                    assets={assetsTable}
                                    refreshAssets={refreshAssets}
                                    refreshGroups={refreshGroupsManaged}
                                    refreshBuildings={refreshBuildings}
                                    refreshFloors={refreshFloors}
                                />
                            </GroupsManagedProvider>
                        )}
                        {optionToShow === GROUP_ADMIN_OPTIONS.GROUP_MEMBERS && (
                            <GroupMembersProvider>
                                <GroupMembersContainer
                                    groupMembers={groupMembersTable}
                                    refreshGroupMembers={refreshGroupMembers}
                                />
                            </GroupMembersProvider>
                        )}
                        {optionToShow === GROUP_ADMIN_OPTIONS.ROLES && <RolesContainer groupsManaged={groupsManagedTable} />}
                        {optionToShow === GROUP_ADMIN_OPTIONS.S3_STORAGE && (
                            <AssetS3FolderProvider>
                                <AssetS3FolderContainer
                                    assetS3Folders={assetS3FoldersTable}
                                    refreshAssetS3Folders={refreshAssetS3Folders}
                                />
                            </AssetS3FolderProvider>
                        )}
                        {optionToShow === GROUP_ADMIN_OPTIONS.KNOWLEDGE && (
                            <KnowledgeContainer groupsManaged={groupsManagedTable} />
                        )}
                        {optionToShow === GROUP_ADMIN_OPTIONS.SKILLS && (
                            <SkillsContainer scope="group" groupsManaged={groupsManagedTable} />
                        )}
                        {optionToShow === GROUP_ADMIN_OPTIONS.ML_MODELS && (
                            <MlModelsProvider>
                                <MlModelsContainer
                                    groupsManaged={groupsManagedTable}
                                    mlModels={mlModelsTable}
                                    refreshMlModels={refreshMlModels}
                                />
                            </MlModelsProvider>
                        )}
                        {optionToShow === GROUP_ADMIN_OPTIONS.ALARM_HISTORY && (
                            <AlarmHistoryContainer groupsManaged={groupsManagedTable} digitalTwins={digitalTwinsTable} />
                        )}
                        {optionToShow === GROUP_ADMIN_OPTIONS.APPROVAL_HISTORY && (
                            <ApprovalHistoryContainer groupsManaged={groupsManagedTable} digitalTwins={digitalTwinsTable} />
                        )}
                        {optionToShow === GROUP_ADMIN_OPTIONS.AI_USAGE && <GroupAiUsageContainer />}
                        {optionToShow === GROUP_ADMIN_OPTIONS.TASKS && <TasksContainer groupsManaged={groupsManagedTable} />}
                        {optionToShow === GROUP_ADMIN_OPTIONS.ASSET_GRAPH && <AssetGraphContainer />}
                    </>
                )}
            </ContentContainer>
        </>
    );
};

export default GroupAdminOptions;
