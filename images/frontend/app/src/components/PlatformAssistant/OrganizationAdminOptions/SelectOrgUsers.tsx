import { FC, useMemo } from "react";
import { useTable } from "../../../state";
import SelectCards from "../Utils/SelectCards";
import { PERSON_SORTS, personCard } from "../Utils/personCard";
import { ISelectOrgUser } from "../TableColumns/selectOrgUsersColumns";

interface SelectOrgUsersProps {
    orgId: number;
    backToCreate: () => void;
    setSelectedUsersArray: (selectedUsers: ISelectOrgUser[]) => void;
}

const SelectOrgUsers: FC<SelectOrgUsersProps> = ({ orgId, backToCreate, setSelectedUsersArray }) => {
    const table = useTable("selectOrgUsers");
    const users = useMemo(() => table.filter((u) => u.orgId === orgId), [table, orgId]);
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

export default SelectOrgUsers;
