import React, { FC, useCallback, useMemo } from 'react'
import { Users } from "lucide-react";
import { useTable } from "../../../state";
import CardList, { CardView } from "../Utils/CardList";
import { optionFilter, roleTag } from "../Utils/cardModel";
import { PERSON_SORTS, personCard } from "../Utils/personCard";
import { GROUP_MEMBERS_OPTIONS } from '../Utils/platformAssistantOptions';
import EditGroupMember from './EditGroupMember';
import { setGroupMembersOptionToShow, useGroupMembersDispatch, useGroupMembersOptionToShow } from '../../../contexts/groupMembersOptions';
import { DeleteGroupMemberModal, EditGroupMember as EditMemberButton, IGroupMember } from '../TableColumns/groupMemberColumns';

interface GroupMembersContainerProps {
    groupMembers: IGroupMember[];
    refreshGroupMembers: () => void;
}

const GroupMembersContainer: FC<GroupMembersContainerProps> = ({ groupMembers, refreshGroupMembers }) => {
    const groupMembersDispatch = useGroupMembersDispatch();
    const groupMembersOptionToShow = useGroupMembersOptionToShow();

    const showGroupMemberTableOption = useCallback(() => {
        setGroupMembersOptionToShow(groupMembersDispatch, { groupMembersOptionToShow: GROUP_MEMBERS_OPTIONS.TABLE });
    }, [groupMembersDispatch])

    const groupsManaged = useTable("groupsManaged");
    const groupNames = useMemo(() => new Map(groupsManaged.map((g) => [g.id, g.name])), [groupsManaged]);
    const filters = useMemo(
        () => [
            ...optionFilter("Group", "All the groups", groupMembers, (m) => m.groupId, (m) => groupNames.get(m.groupId) ?? `Group ${m.groupId}`),
            ...optionFilter("Role", "All the roles", groupMembers, (m) => m.roleName || m.roleInGroup),
        ],
        [groupMembers, groupNames],
    );
    const card = useCallback(
        (m: IGroupMember, index: number): CardView => {
            const person = personCard(m);
            return {
                ...person,
                lines: [...(person.lines ?? []), { icon: <Users size={14} />, text: groupNames.get(m.groupId) }],
                tags: m.roleName ? [{ ...roleTag(m.roleName), title: `Role of the group, from ${m.roleInGroup}` }] : m.roleInGroup ? [roleTag(m.roleInGroup)] : [],
                actions: (
                    <>
                        <EditMemberButton groupId={m.groupId} userId={m.userId} rowIndex={index} />
                        <DeleteGroupMemberModal groupId={m.groupId} userId={m.userId} rowIndex={index} refreshGroupMembers={refreshGroupMembers} />
                    </>
                ),
            };
        },
        [groupNames, refreshGroupMembers],
    );

    return (
        <>
            {groupMembersOptionToShow === GROUP_MEMBERS_OPTIONS.EDIT_GROUP_MEMBER &&
                <EditGroupMember
                    groupMembers={groupMembers}
                    refreshGroupMembers={refreshGroupMembers}
                    backToTable={showGroupMemberTableOption}
                />
            }
            {groupMembersOptionToShow === GROUP_MEMBERS_OPTIONS.TABLE &&
                <CardList
                    title="Group members"
                    items={groupMembers}
                    keyOf={(m) => `${m.groupId}-${m.userId}`}
                    card={card}
                    sorts={PERSON_SORTS}
                    filters={filters}
                    itemName="member"
                    reload={refreshGroupMembers}
                />
            }
        </>
    )
}

export default GroupMembersContainer;