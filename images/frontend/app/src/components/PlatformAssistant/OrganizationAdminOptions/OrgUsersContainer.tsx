import React, { FC, useCallback, useMemo } from 'react'
import { Landmark } from "lucide-react";
import { useTable } from "../../../state";
import CardList, { CardView } from "../Utils/CardList";
import { optionFilter, roleTag } from "../Utils/cardModel";
import { PERSON_SORTS, personCard } from "../Utils/personCard";
import { ORG_USERS_OPTIONS } from '../Utils/platformAssistantOptions';
import { DeleteOrgUserModal, EditOrgUser as EditUserButton, IOrgUser } from '../TableColumns/orgUsersColumns';
import EditOrgUser from './EditOrgUser';
import {
    useOrgUsersDispatch,
    useOrgUsersOptionToShow,
    setOrgUsersOptionToShow
} from '../../../contexts/orgUsersOptions';

interface OrgUsersContainerProps {
    orgUsers: IOrgUser[];
    refreshOrgUsers: () => void;
}

const OrgUsersContainer: FC<OrgUsersContainerProps> = ({ orgUsers, refreshOrgUsers }) => {
    const orgUsersDispatch = useOrgUsersDispatch();
    const orgUsersOptionToShow = useOrgUsersOptionToShow();

    const showOrgUsersTableOption =    useCallback(() => {
        setOrgUsersOptionToShow(orgUsersDispatch, { orgUsersOptionToShow: ORG_USERS_OPTIONS.TABLE });
    }, [orgUsersDispatch])

    const orgsManaged = useTable("orgsManaged");
    const orgNames = useMemo(() => new Map(orgsManaged.map((o) => [Number(o.id), o.name])), [orgsManaged]);
    const filters = useMemo(
        () => [
            ...optionFilter("Organization", "All the organizations", orgUsers, (u) => u.orgId, (u) => orgNames.get(Number(u.orgId)) ?? `Organization ${u.orgId}`),
            ...optionFilter("Role", "All the roles", orgUsers, (u) => u.roleInOrg),
        ],
        [orgUsers, orgNames],
    );
    const card = useCallback(
        (u: IOrgUser, index: number): CardView => {
            const person = personCard(u);
            return {
                ...person,
                lines: [...(person.lines ?? []), { icon: <Landmark size={14} />, text: orgNames.get(Number(u.orgId)) }],
                tags: u.roleInOrg ? [roleTag(u.roleInOrg)] : [],
                actions: (
                    <>
                        <EditUserButton orgId={u.orgId} userId={u.userId} rowIndex={index} />
                        <DeleteOrgUserModal orgId={u.orgId} userId={u.userId} rowIndex={index} refreshOrgUsers={refreshOrgUsers} />
                    </>
                ),
            };
        },
        [orgNames, refreshOrgUsers],
    );

    return (
        <>
            {orgUsersOptionToShow === ORG_USERS_OPTIONS.EDIT_ORG_USER &&
                <EditOrgUser
                orgUsers={orgUsers}
                backToTable={showOrgUsersTableOption}
                refreshOrgUsers={refreshOrgUsers}
            />
            }
            {orgUsersOptionToShow === ORG_USERS_OPTIONS.TABLE &&
                <CardList
                    title="Users"
                    items={orgUsers}
                    keyOf={(u) => `${u.orgId}-${u.userId}`}
                    card={card}
                    sorts={PERSON_SORTS}
                    filters={filters}
                    itemName="user"
                    reload={refreshOrgUsers}
                />
            }
        </>
    )
}

export default OrgUsersContainer;