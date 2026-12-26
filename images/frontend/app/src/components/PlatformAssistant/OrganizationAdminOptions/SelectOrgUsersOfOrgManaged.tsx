import { FC, useMemo } from "react";
import { useTable } from "../../../state";
import SelectCards from "../Utils/SelectCards";
import { PERSON_SORTS, personCard } from "../Utils/personCard";
import { ISelectOrgUser } from "../TableColumns/selectOrgUsersColumns";

interface SelectOrgUsersOfOrgManagedProps {
    orgId: number;
    backToCreate: () => void;
    setSelectedUsersArray: (selectedUsers: ISelectOrgUser[]) => void;
}

const SelectOrgUsersOfOrgManaged: FC<SelectOrgUsersOfOrgManagedProps> = ({ orgId, backToCreate, setSelectedUsersArray }) => {
    const table = useTable("orgUsers");
    const users = useMemo<ISelectOrgUser[]>(
        () =>
            table
                .filter((u) => u.orgId === orgId)
                .map(({ orgId, userId, firstName, surname, email, login }) => ({ orgId, userId, firstName, surname, email, login })),
        [table, orgId],
    );
    const back = (selected: ISelectOrgUser[]) => {
        setSelectedUsersArray(selected);
        backToCreate();
    };
    return (
        <SelectCards
            title="Select users"
            items={users}
            keyOf={(u) => u.userId}
            card={personCard}
            sorts={PERSON_SORTS}
            itemName="user"
            multiple
            onAccept={back}
            onCancel={() => back([])}
        />
    );
};

export default SelectOrgUsersOfOrgManaged;
