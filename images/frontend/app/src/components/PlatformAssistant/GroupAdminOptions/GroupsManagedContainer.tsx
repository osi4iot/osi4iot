import React, { FC, useState, useCallback, useMemo } from 'react'
import { toast } from 'react-toastify';
import { Landmark, Users } from "lucide-react";
import { canAdministerGroup } from "../../../tools/groupRoles";
import CardList, { CardSort, CardView } from "../Utils/CardList";
import { byText, CARD_COLORS, newestFirst, optionFilter, roleTag, serviceTags } from "../Utils/cardModel";
import ControlRoomButton from "./ControlRoomButton";
import { GROUPS_MANAGED_OPTIONS } from '../Utils/platformAssistantOptions';
import {
    useGroupsManagedDispatch,
    useGroupsManagedOptionToShow,
    setGroupsManagedOptionToShow,
} from '../../../contexts/groupsManagedOptions';
import CreateGroupMember from './CreateGroupMember';
import {
    AddGroupMembers,
    ChangeGroupHashModal,
    EditGroupManaged as EditGroupButton,
    IGroupManaged,
    RemoveAllGroupMembersModal,
} from '../TableColumns/groupsManagedColumns';
import EditGroupManaged from './EditGroupManaged';
import { IOrgOfGroupsManaged } from '../TableColumns/orgsOfGroupsManagedColumns';
import { IBuilding } from '../TableColumns/buildingsColumns';
import { IFloor } from '../TableColumns/floorsColumns';
import { IAsset } from '../TableColumns/assetsColumns';
import { IAssetType } from '../TableColumns/assetTypesColumns';


export interface IGroupMemberInput {
    firstName: string;
    surname: string;
    email: string;
    roleInGroup: string;
}

export interface IGroupMembersInput {
    members: IGroupMemberInput[];
}

const initialGroupsMembersData = {
    members: [
        {
            firstName: "",
            surname: "",
            email: "",
            roleInGroup: "Viewer"
        }
    ]
}

const SORTS: CardSort<IGroupManaged>[] = [{ label: "By name", compare: byText((g) => g.name) }, newestFirst()];

interface GroupsManagedContainerProps {
    orgsOfGroupManaged: IOrgOfGroupsManaged[];
    groupsManaged: IGroupManaged[];
    buildingsFiltered: IBuilding[];
    floorsFiltered: IFloor[];
    refreshGroupsManaged: () => void;
    refreshGroupMembers: () => void;
    assetTypes: IAssetType[];
    assets: IAsset[];
    refreshAssets: () => void;
    refreshGroups: () => void;
    refreshBuildings: () => void;
    refreshFloors: () => void;
}

const GroupsManagedContainer: FC<GroupsManagedContainerProps> = ({
    orgsOfGroupManaged,
    groupsManaged,
    buildingsFiltered,
    floorsFiltered,
    refreshGroupsManaged,
    refreshGroupMembers,
    assetTypes,
    assets,
    refreshAssets,
    refreshGroups,
    refreshBuildings,
    refreshFloors,
}) => {
    const groupsManagedDispatch = useGroupsManagedDispatch();
    const groupsManagedOptionToShow = useGroupsManagedOptionToShow();
    const [groupMembersInputData, setGroupMembersInputData] = useState<IGroupMembersInput>(initialGroupsMembersData);

    const showGroupsManagedTableOption = useCallback(() => {
        setGroupsManagedOptionToShow(groupsManagedDispatch, { groupsManagedOptionToShow: GROUPS_MANAGED_OPTIONS.TABLE });
    }, [groupsManagedDispatch]);


    const showSelectLocationOption = useCallback(() => {
        if (buildingsFiltered.length !== 0 && floorsFiltered.length !== 0) {
            setGroupsManagedOptionToShow(groupsManagedDispatch, { groupsManagedOptionToShow: GROUPS_MANAGED_OPTIONS.EDIT_GROUP_MANAGED });
        } else {
            const warningMessage = "To select a location for the building and floor geodata must be already entered"
            toast.warning(warningMessage);
        }
    }, [groupsManagedDispatch, buildingsFiltered.length, floorsFiltered.length]);

    const orgNames = useMemo(() => new Map(orgsOfGroupManaged.map((o) => [Number(o.id), o.name])), [orgsOfGroupManaged]);
    const filters = useMemo(
        () => optionFilter("Organization", "All the organizations", groupsManaged, (g) => g.orgId, (g) => orgNames.get(Number(g.orgId)) ?? `Organization ${g.orgId}`),
        [groupsManaged, orgNames],
    );
    const card = useCallback(
        (g: IGroupManaged, index: number): CardView => ({
            title: g.name,
            subtitle: g.acronym,
            icon: <Users size={22} />,
            color: CARD_COLORS.teal,
            lines: [{ icon: <Landmark size={14} />, text: orgNames.get(Number(g.orgId)) }],
            tags: [
                { ...roleTag(g.roleInGroup || "Admin"), title: "Your role in the group" },
                // (the table of the state says it with a word)
                ...((g.isOrgDefaultGroup as unknown) === "Default" || g.isOrgDefaultGroup === true ? [{ label: "Default group", color: CARD_COLORS.grey }] : []),
                ...serviceTags(g),
            ],
            details: [
                { label: "Id", value: g.id },
                { label: "Group hash", value: g.groupUid, copy: true },
                { label: "Folder permission", value: g.folderPermission },
                { label: "Telegram", value: g.telegramInvitationLink, copy: true },
                { label: "Telegram chat id", value: g.telegramChatId, copy: true },
            ],
            // what only the group's administrators do: its members, its hash, its settings
            ...(canAdministerGroup(g) && {
                moreActions: (
                    <>
                        <ChangeGroupHashModal groupId={g.id} refreshGroupsManaged={refreshGroupsManaged} />
                        <RemoveAllGroupMembersModal groupId={g.id} refreshGroupMembers={refreshGroupMembers} />
                    </>
                ),
                actions: (
                    <>
                        <EditGroupButton
                            groupId={g.id}
                            rowIndex={index}
                            groupManagedData={{
                                groupId: g.id,
                                name: g.name,
                                acronym: g.acronym,
                                orgId: g.orgId,
                                folderPermission: g.folderPermission,
                                telegramInvitationLink: g.telegramInvitationLink,
                                telegramChatId: g.telegramChatId,
                            }}
                        />
                        <AddGroupMembers groupManagedId={Number(g.id)} rowIndex={index} />
                        <ControlRoomButton groupId={g.id} context="group" />
                    </>
                ),
            }),
        }),
        [orgNames, refreshGroupMembers, refreshGroupsManaged],
    );

    return (
        <>
            {groupsManagedOptionToShow === GROUPS_MANAGED_OPTIONS.TABLE &&
                <CardList
                    title="Groups"
                    items={groupsManaged}
                    keyOf={(g) => g.id}
                    card={card}
                    sorts={SORTS}
                    filters={filters}
                    itemName="group"
                    reload={refreshGroupsManaged}
                />
            }
            {groupsManagedOptionToShow === GROUPS_MANAGED_OPTIONS.CREATE_GROUP_MEMBERS &&
                <CreateGroupMember
                    refreshGroupMembers={refreshGroupMembers}
                    backToTable={showGroupsManagedTableOption}
                    groupMembersInputData={groupMembersInputData}
                    setGroupMembersInputData={setGroupMembersInputData}
                />
            }
            {groupsManagedOptionToShow === GROUPS_MANAGED_OPTIONS.EDIT_GROUP_MANAGED &&
                <EditGroupManaged
                    orgsOfGroupManaged={orgsOfGroupManaged}
                    groupsManaged={groupsManaged}
                    backToTable={showGroupsManagedTableOption}
                    refreshGroupsManaged={refreshGroupsManaged}
                    selectLocationOption={showSelectLocationOption}
                />
            }
        </>
    )
}

export default GroupsManagedContainer;