import { distinctAcronyms } from "../../../tools/distinctAcronyms";
import { FC, useCallback, useMemo } from "react";
import { Landmark, MapPin, Users } from "lucide-react";
import { useTable } from "../../../state";
import CardList, { CardFilter, CardSort, CardView } from "../Utils/CardList";
import { byText, CARD_COLORS, newestFirst, serviceTags } from "../Utils/cardModel";
import { GROUPS_OPTIONS } from "../Utils/platformAssistantOptions";
import CreateGroup, { initialCreateGroupInputData } from "./CreateGroup";
import EditGroup from "./EditGroup";
import { useGroupsDispatch, useGroupsOptionToShow, setGroupInputData, setGroupsOptionToShow, useGroupInputData } from "../../../contexts/groupsOptions";
import { DeleteGroupModal, EditGroup as EditGroupButton, groupInputDataOf, IGroup } from "../TableColumns/groupsColumns";
import { placesText } from "./groupPlacesModel";

type GroupRow = IGroup & { placesText: string };
const SORTS: CardSort<GroupRow>[] = [{ label: "By name", compare: byText((g) => g.name) }, newestFirst()];
const searchText = (g: GroupRow) => [g.groupUid];

interface GroupsContainerProps {
    groups: IGroup[];
    refreshGroups: () => void;
}

const GroupsContainer: FC<GroupsContainerProps> = ({ groups, refreshGroups }) => {
    const groupsDispatch = useGroupsDispatch();
    const groupsOptionToShow = useGroupsOptionToShow();
    const orgsManaged = useTable("orgsManaged");
    const orgsManagedTable = useMemo(() => distinctAcronyms(orgsManaged), [orgsManaged]);
    // (the main organization of the platform only has its default group)
    const orgsWithGroups = useMemo(() => orgsManagedTable.filter((o) => o.role !== "Main"), [orgsManagedTable]);
    const groupPlaces = useTable("groupPlaces");
    // por defecto, la primera organización gestionada; se respeta la elegida en el formulario al volver de
    // "Select user" (antes se sobrescribía siempre con la primera)
    const storedGroupData = useGroupInputData();
    const initialGroupData = useMemo(
        () =>
            storedGroupData.orgAcronym
                ? storedGroupData
                : { ...storedGroupData, orgId: orgsWithGroups[0]?.id ?? 0, orgAcronym: orgsWithGroups[0]?.acronym ?? "" },
        [storedGroupData, orgsWithGroups],
    );
    const rows = useMemo(() => {
        const byGroup = new Map(groupPlaces.map((g) => [g.groupId, placesText(g)]));
        return groups.map((g) => ({ ...g, placesText: byGroup.get(Number(g.id)) ?? "" }));
    }, [groups, groupPlaces]);
    const orgNames = useMemo(() => new Map(orgsManagedTable.map((o) => [Number(o.id), o.name])), [orgsManagedTable]);
    // of whom administers several organizations
    const filters = useMemo<CardFilter<GroupRow>[]>(
        () =>
            orgNames.size < 2
                ? []
                : [
                      {
                          label: "Organization",
                          all: "All the organizations",
                          options: [...orgNames].map(([id, name]) => ({ value: String(id), label: name })),
                          matches: (g, value) => String(g.orgId) === value,
                      },
                  ],
        [orgNames],
    );
    const card = useCallback(
        (g: GroupRow, index: number): CardView => ({
            title: g.name,
            subtitle: g.acronym,
            icon: <Users size={22} />,
            color: CARD_COLORS.teal,
            lines: [
                { icon: <Landmark size={14} />, text: orgNames.get(Number(g.orgId)) },
                { icon: <MapPin size={14} />, text: g.placesText && (g.placesText === "All" ? "All the places" : g.placesText) },
            ],
            tags: [
                // (the table of the state says it with a word)
                ...((g.isOrgDefaultGroup as unknown) === "Default" || g.isOrgDefaultGroup === true ? [{ label: "Default group", color: CARD_COLORS.grey }] : []),
                ...serviceTags(g),
            ],
            actions: (
                <>
                    <EditGroupButton groupId={g.id} rowIndex={index} groupInputData={groupInputDataOf(g)} />
                    <DeleteGroupModal orgId={g.orgId} groupId={g.id} rowIndex={index} refreshGroups={refreshGroups} />
                </>
            ),
        }),
        [orgNames, refreshGroups],
    );

    const showGroupsTableOption = useCallback(() => {
        setGroupsOptionToShow(groupsDispatch, { groupsOptionToShow: GROUPS_OPTIONS.TABLE });
    }, [groupsDispatch]);

    return (
        <>
            {groupsOptionToShow === GROUPS_OPTIONS.CREATE_GROUP && (
                <CreateGroup
                    initialGroupData={initialGroupData}
                    orgsManagedTable={orgsWithGroups}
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
                <CardList
                    title="Groups"
                    items={rows}
                    keyOf={(g) => g.id}
                    card={card}
                    searchText={searchText}
                    sorts={SORTS}
                    filters={filters}
                    itemName="group"
                    reload={refreshGroups}
                    onCreate={
                        orgsWithGroups.length === 0
                            ? undefined
                            : () => {
                                  // an empty form: the edit icon of a group keeps its data in the same place, without administrators
                                  setGroupInputData(groupsDispatch, { groupInputFormData: { ...initialCreateGroupInputData } });
                                  setGroupsOptionToShow(groupsDispatch, { groupsOptionToShow: GROUPS_OPTIONS.CREATE_GROUP });
                              }
                    }
                />
            )}
        </>
    );
};

export default GroupsContainer;
