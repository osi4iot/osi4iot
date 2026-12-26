import React, { FC, useState, useCallback } from 'react'
import { Landmark, MapPin } from "lucide-react";
import CardList, { CardSort, CardView } from "../Utils/CardList";
import { byText, CARD_COLORS, newestFirst, placeText, serviceTags } from "../Utils/cardModel";
import { OrgOverviewButton } from "../GroupAdminOptions/ControlRoomButton";
import { ORGS_MANAGED_OPTIONS } from '../Utils/platformAssistantOptions';
import { AddOrgUsers, IOrgManaged, RemoveAllOrgUsersModal } from '../TableColumns/organizationsManagedColumns';
import CreateOrgUser from '../OrganizationAdminOptions/CreateOrgUser';
import {
    useOrgsManagedDispatch,
    useOrgsManagedOptionToShow,
    setOrgsManagedOptionToShow
} from '../../../contexts/orgsManagedOptions';


export interface IOrgUserInput {
    firstName: string;
    surname: string;
    login: string;
    email: string;
    roleInOrg: string;
}

export interface IOrgUsersInput {
    users: IOrgUserInput[];
}

const initialOrgUsersData = {
    users: [
        {
            firstName: "",
            surname: "",
            email: "",
            login: "",
            roleInOrg: "Viewer"
        }
    ]
}

const SORTS: CardSort<IOrgManaged>[] = [{ label: "By name", compare: byText((o) => o.name) }, newestFirst()];

interface OrgsManagedContainerProps {
    orgsManaged: IOrgManaged[];
    refreshOrgsManaged: () => void;
    refreshOrgUsers: () => void;
}

const OrgsManagedContainer: FC<OrgsManagedContainerProps> = ({ orgsManaged, refreshOrgsManaged, refreshOrgUsers }) => {
    const orgsManagedDispatch = useOrgsManagedDispatch();
    const orgsManageOptionToShow = useOrgsManagedOptionToShow();
    const [orgUsersInputData, setOrgUsersInputData] = useState<IOrgUsersInput>(initialOrgUsersData)

    const showOrgsManagedTableOption = useCallback(() => {
        setOrgsManagedOptionToShow(orgsManagedDispatch, { orgsManagedOptionToShow: ORGS_MANAGED_OPTIONS.TABLE });
    }, [orgsManagedDispatch]);

    const card = useCallback(
        (o: IOrgManaged, index: number): CardView => ({
            title: o.name,
            subtitle: o.acronym,
            icon: <Landmark size={22} />,
            color: CARD_COLORS.blue,
            lines: [{ icon: <MapPin size={14} />, text: placeText(o) }],
            tags: serviceTags(o),
            details: [
                { label: "Id", value: o.id },
                { label: "Role", value: o.role },
                { label: "Org hash", value: o.orgHash, copy: true },
            ],
            moreActions: <RemoveAllOrgUsersModal orgId={o.id} refreshOrgUsers={refreshOrgUsers} />,
            actions: (
                <>
                    <AddOrgUsers orgManagedId={Number(o.id)} rowIndex={index} />
                    <OrgOverviewButton orgId={Number(o.id)} />
                </>
            ),
        }),
        [refreshOrgUsers],
    );

    return (
        <>
            {orgsManageOptionToShow === ORGS_MANAGED_OPTIONS.TABLE &&
                <CardList
                    title="Organizations"
                    items={orgsManaged}
                    keyOf={(o) => o.id}
                    card={card}
                    sorts={SORTS}
                    itemName="organization"
                    reload={refreshOrgsManaged}
                />
            }
            {orgsManageOptionToShow === ORGS_MANAGED_OPTIONS.CREATE_ORG_USERS &&
                <CreateOrgUser
                    refreshOrgUsers={refreshOrgUsers}
                    backToTable={showOrgsManagedTableOption}
                    orgUsersInputData={orgUsersInputData}
                    setOrgUsersInputData={setOrgUsersInputData}
                />
            }
        </>
    )
}

export default OrgsManagedContainer;