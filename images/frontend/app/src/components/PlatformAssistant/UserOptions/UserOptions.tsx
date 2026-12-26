import { FC, useCallback } from 'react'
import styled from "styled-components";
import Loader from "../../Tools/Loader";
import { Landmark, MapPin, Users } from 'lucide-react';
import CardList, { CardSort, CardView } from '../Utils/CardList';
import { addressText, byText, CARD_COLORS, placeText, roleTag } from '../Utils/cardModel';
import { IMembershipInOrgs } from '../TableColumns/membershipInOrgs';
import { IMembershipInGroups } from '../TableColumns/membershipInGroups';
import { USER_OPTIONS } from '../Utils/platformAssistantOptions';
import UserProfile from './UserProfile';
import { reloadTable, usePersistentState, useTable, useTablesPending } from '../../../state';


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

const ORG_SORTS: CardSort<IMembershipInOrgs>[] = [{ label: "By name", compare: byText((o) => o.name) }];
const orgCard = (o: IMembershipInOrgs): CardView => ({
    title: o.name,
    subtitle: o.acronym,
    icon: <Landmark size={22} />,
    color: CARD_COLORS.blue,
    lines: [{ icon: <MapPin size={14} />, text: placeText(o) }],
    tags: o.roleInOrg ? [{ ...roleTag(o.roleInOrg), title: "Your role" }] : [],
    details: [
        { label: "Id", value: o.id },
        { label: "Address", value: addressText(o) },
    ],
});

const GROUP_SORTS: CardSort<IMembershipInGroups>[] = [{ label: "By name", compare: byText((g) => g.name) }];
const groupCard = (g: IMembershipInGroups): CardView => ({
    title: g.name,
    subtitle: g.acronym,
    icon: <Users size={22} />,
    color: CARD_COLORS.teal,
    tags: g.roleInGroup ? [{ ...roleTag(g.roleInGroup), title: "Your role" }] : [],
    details: [
        { label: "Id", value: g.groupId },
        { label: "Organization id", value: g.orgId },
        { label: "Telegram", value: g.telegramInvitationLink, copy: true },
        { label: "Telegram chat id", value: g.telegramChatId, copy: true },
    ],
});

const UserOptions: FC<{}> = () => {
    // sección abierta: la elige el menú lateral y se conserva al cambiar de capa
    const [optionToShow] = usePersistentState("user.optionToShow", USER_OPTIONS.USER_PROFILE);

    const userProfileTable = useTable("userProfile");
    const orgsMembershipTable = useTable("orgsMembership");
    const groupsMembershipTable = useTable("groupsMembership");
    const loading = useTablesPending(["userProfile", "orgsMembership", "groupsMembership"]);

    const refreshUserProfile = useCallback(() => reloadTable("userProfile"), []);
    const refreshOrgsMembership = useCallback(() => reloadTable("orgsMembership"), []);
    const refreshGroupsMembership = useCallback(() => reloadTable("groupsMembership"), []);


    return (
        <>
            <ContentContainer >
                {loading ?
                    <Loader />
                    :
                    <>
                        {
                            optionToShow === USER_OPTIONS.USER_PROFILE &&
                            <UserProfile userProfile={userProfileTable} refreshUserProfile={refreshUserProfile} />
                        }
                        {
                            optionToShow === USER_OPTIONS.MEMBERSHIP_IN_ORGS
                            &&
                            <CardList
                                title="My organizations"
                                items={orgsMembershipTable}
                                keyOf={(o) => o.id}
                                card={orgCard}
                                sorts={ORG_SORTS}
                                itemName="organization"
                                reload={refreshOrgsMembership}
                            />}
                        {
                            optionToShow === USER_OPTIONS.MEMBERSHIP_IN_GROUPS
                            &&
                            <CardList
                                title="My groups"
                                items={groupsMembershipTable}
                                keyOf={(g) => g.groupId}
                                card={groupCard}
                                sorts={GROUP_SORTS}
                                itemName="group"
                                reload={refreshGroupsMembership}
                            />}
                    </>
                }
            </ContentContainer>
        </>
    )
}

export default UserOptions;
