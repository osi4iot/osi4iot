// Home → Select group: the group that the map, the contents, the assets graph and the search show, or all those of the
// organization
import { FC } from "react";
import { UsersRound } from "lucide-react";
import { IDigitalTwinState, ISensorState } from "../Geolocation/GeolocationContainer";
import { findOutStatus, statusTag } from "../Geolocation/statusTools";
import useAssetStates from "../Geolocation/useAssetStates";
import { IGroupManaged } from "../TableColumns/groupsManagedColumns";
import { CardSort, CardView } from "../Utils/CardList";
import { CARD_COLORS, roleTag } from "../Utils/cardModel";
import SelectCards from "../Utils/SelectCards";

const ALL = 0;
interface Item {
    id: number;
    group: IGroupManaged | null;
}

// (all of them, always the first)
const SORTS: CardSort<Item>[] = [
    { label: "By name", compare: (a, b) => (a.group ? 1 : 0) - (b.group ? 1 : 0) || (a.group?.name ?? "").localeCompare(b.group?.name ?? "", undefined, { numeric: true }) },
];

interface SelectHomeGroupProps {
    groups: IGroupManaged[];
    selected: IGroupManaged | null;
    onAccept: (group: IGroupManaged | null) => void;
    onCancel: () => void;
    digitalTwinsState: IDigitalTwinState[];
    setDigitalTwinsState: (digitalTwinsState: IDigitalTwinState[]) => void;
    sensorsState: ISensorState[];
    setSensorsState: (sensorsState: ISensorState[]) => void;
}

const SelectHomeGroup: FC<SelectHomeGroupProps> = ({ groups, selected, onAccept, onCancel, ...states }) => {
    useAssetStates(states);
    const items: Item[] = [{ id: ALL, group: null }, ...groups.map((group) => ({ id: group.id, group }))];
    const card = ({ group }: Item): CardView => {
        const of = <T extends { groupId: number }>(rows: T[]) => (group ? rows.filter((row) => row.groupId === group.id) : rows);
        const state = statusTag(findOutStatus(of(states.digitalTwinsState), of(states.sensorsState)));
        return {
            title: group?.name ?? "All the groups",
            subtitle: group?.acronym,
            icon: <UsersRound size={22} />,
            color: group ? CARD_COLORS.teal : CARD_COLORS.blue,
            tags: group?.roleInGroup ? [roleTag(group.roleInGroup), state] : [state],
        };
    };
    return (
        <SelectCards
            title="Select group"
            items={items}
            keyOf={(item) => item.id}
            card={card}
            sorts={SORTS}
            itemName="option"
            initial={items.find((item) => item.id === (selected?.id ?? ALL))}
            onAccept={([item]) => onAccept(item.group)}
            onCancel={onCancel}
        />
    );
};

export default SelectHomeGroup;
