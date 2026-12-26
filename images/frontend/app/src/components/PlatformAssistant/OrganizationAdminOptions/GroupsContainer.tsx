import { FC, useCallback, useMemo } from "react";
import { useTable } from "../../../state";
import TableWithPagination from "../Utils/TableWithPagination";
import { GROUPS_OPTIONS } from "../Utils/platformAssistantOptions";
import CreateGroup, { initialCreateGroupInputData } from "./CreateGroup";
import EditGroup from "./EditGroup";
import { useGroupsDispatch, useGroupsOptionToShow, setGroupInputData, setGroupsOptionToShow, useGroupInputData } from "../../../contexts/groupsOptions";
import { IGroup, Create_GROUPS_COLUMNS } from "../TableColumns/groupsColumns";
import { Column } from "../Utils/platformTable";
import { placesText } from "./groupPlacesModel";

interface GroupsContainerProps {
    groups: IGroup[];
    refreshGroups: () => void;
}

const GroupsContainer: FC<GroupsContainerProps> = ({ groups, refreshGroups }) => {
    const groupsDispatch = useGroupsDispatch();
    const groupsOptionToShow = useGroupsOptionToShow();
    const orgsManagedTable = useTable("orgsManaged");
    const groupPlaces = useTable("groupPlaces");
    // por defecto, la primera organización gestionada; se respeta la elegida en el formulario al volver de
    // "Select user" (antes se sobrescribía siempre con la primera)
    const storedGroupData = useGroupInputData();
    const initialGroupData = useMemo(
        () =>
            storedGroupData.orgAcronym
                ? storedGroupData
                : { ...storedGroupData, orgAcronym: orgsManagedTable[0]?.acronym ?? "" },
        [storedGroupData, orgsManagedTable],
    );
    const rows = useMemo(() => {
        const byGroup = new Map(groupPlaces.map((g) => [g.groupId, placesText(g)]));
        return groups.map((g) => ({ ...g, placesText: byGroup.get(Number(g.id)) ?? "" }));
    }, [groups, groupPlaces]);

    const showGroupsTableOption = useCallback(() => {
        setGroupsOptionToShow(groupsDispatch, { groupsOptionToShow: GROUPS_OPTIONS.TABLE });
    }, [groupsDispatch]);

    return (
        <>
            {groupsOptionToShow === GROUPS_OPTIONS.CREATE_GROUP && (
                <CreateGroup
                    initialGroupData={initialGroupData}
                    orgsManagedTable={orgsManagedTable}
                    backToTable={showGroupsTableOption}
                    refreshGroups={refreshGroups}
                />
            )}
            {groupsOptionToShow === GROUPS_OPTIONS.EDIT_GROUP && (
                <EditGroup
                    groups={groups}
                    orgsManagedTable={orgsManagedTable}
                    backToTable={showGroupsTableOption}
                    refreshGroups={refreshGroups}
                />
            )}
            {groupsOptionToShow === GROUPS_OPTIONS.TABLE && (
                <TableWithPagination
                    dataTable={rows}
                    columnsTable={Create_GROUPS_COLUMNS(refreshGroups) as Column<any>[]}
                    componentName="group"
                    reloadTable={refreshGroups}
                    createComponent={() => {
                        // an empty form: the edit icon of a group keeps its data in the same place, without administrators
                        setGroupInputData(groupsDispatch, { groupInputFormData: { ...initialCreateGroupInputData } });
                        setGroupsOptionToShow(groupsDispatch, { groupsOptionToShow: GROUPS_OPTIONS.CREATE_GROUP });
                    }}
                />
            )}
        </>
    );
};

export default GroupsContainer;
