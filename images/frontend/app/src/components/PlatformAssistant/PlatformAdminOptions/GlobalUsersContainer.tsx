import React, { FC, useCallback } from 'react'
import { DeleteGlobalUserModal, EditGlobalUsers, IGlobalUser } from "../TableColumns/globalUsersColumns";
import CardList, { CardFilter, CardSort, CardView } from '../Utils/CardList';
import { CARD_COLORS, newestFirst } from '../Utils/cardModel';
import { PERSON_SORTS, personCard } from '../Utils/personCard';
import { GLOBAL_USERS_OPTIONS } from '../Utils/platformAssistantOptions';
import CreateGlobalUser from './CreateGlobalUser';
import EditGlobalUser from './EditGlobalUser';
import { useGlobalUsersDispatch, useGlobalUsersOptionToShow, setGlobalUsersOptionToShow } from '../../../contexts/globalUsersOptions';


const SORTS: CardSort<IGlobalUser>[] = [...PERSON_SORTS, newestFirst()];
const FILTERS: CardFilter<IGlobalUser>[] = [
    {
        label: "Role",
        all: "All the users",
        options: [{ value: "Admin", label: "Platform admins" }],
        matches: (u, value) => u.roleInPlatform === value,
    },
];

interface GlobalUsersContainerProps {
    globalUsers: IGlobalUser[];
    refreshGlobalUsers: () => void;
}

const GlobalUsersContainer: FC<GlobalUsersContainerProps> = ({ globalUsers, refreshGlobalUsers }) => {
    const globalUsersDispatch = useGlobalUsersDispatch();
    const globalUsersOptionToShow = useGlobalUsersOptionToShow();

    const showGlobalUsersTableOption = useCallback(() => {
        setGlobalUsersOptionToShow(globalUsersDispatch, { globalUsersOptionToShow: GLOBAL_USERS_OPTIONS.TABLE });
    }, [globalUsersDispatch]);

    const card = useCallback(
        (u: IGlobalUser, index: number): CardView => ({
            ...personCard(u),
            tags: u.roleInPlatform === "Admin" ? [{ label: "Platform admin", color: CARD_COLORS.amber }] : [],
            actions: (
                <>
                    <EditGlobalUsers globalUserId={u.id} rowIndex={index} />
                    <DeleteGlobalUserModal globalUserId={u.id} rowIndex={index} refreshGlobalUsers={refreshGlobalUsers} />
                </>
            ),
        }),
        [refreshGlobalUsers],
    );
        
    return (
        <>

            { globalUsersOptionToShow === GLOBAL_USERS_OPTIONS.CREATE_GLOBAL_USER &&
                <CreateGlobalUser
                    backToTable={showGlobalUsersTableOption}
                    refreshGlobalUsers={refreshGlobalUsers}
                />
            }
            { globalUsersOptionToShow === GLOBAL_USERS_OPTIONS.EDIT_GLOBAL_USER &&
                <EditGlobalUser
                    globalUsers={globalUsers}
                    backToTable={showGlobalUsersTableOption}
                    refreshGlobalUsers={refreshGlobalUsers}
                />}
            { globalUsersOptionToShow === GLOBAL_USERS_OPTIONS.TABLE &&
                <CardList
                    title="Global users"
                    items={globalUsers}
                    keyOf={(u) => u.id}
                    card={card}
                    sorts={SORTS}
                    filters={FILTERS}
                    itemName="global user"
                    reload={refreshGlobalUsers}
                    onCreate={() => setGlobalUsersOptionToShow(globalUsersDispatch, { globalUsersOptionToShow: GLOBAL_USERS_OPTIONS.CREATE_GLOBAL_USER })}
                />
            }

        </>
    )
}

export default GlobalUsersContainer;
