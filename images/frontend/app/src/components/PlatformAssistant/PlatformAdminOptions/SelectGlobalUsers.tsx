import { FC } from "react";
import { useTable } from "../../../state";
import SelectCards from "../Utils/SelectCards";
import { PERSON_SORTS, personCard } from "../Utils/personCard";
import { ISelectGlobalUser } from "../TableColumns/selectGlobalUserColumns";

interface SelectGlobalUsersProps {
    backToCreate: () => void;
    setSelectedUsersArray: (selectedUsers: ISelectGlobalUser[]) => void;
}

const SelectGlobalUsers: FC<SelectGlobalUsersProps> = ({ backToCreate, setSelectedUsersArray }) => {
    const users: ISelectGlobalUser[] = useTable("globalUsers");
    const back = (selected: ISelectGlobalUser[]) => {
        setSelectedUsersArray(selected);
        backToCreate();
    };
    return (
        <SelectCards
            title="Select users"
            items={users}
            keyOf={(u) => u.id}
            card={personCard}
            sorts={PERSON_SORTS}
            itemName="user"
            multiple
            onAccept={back}
            onCancel={() => back([])}
        />
    );
};

export default SelectGlobalUsers;
