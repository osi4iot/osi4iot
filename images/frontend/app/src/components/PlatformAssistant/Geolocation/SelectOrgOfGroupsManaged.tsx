import { FC, useState } from "react";
import { Landmark, MapPin } from "lucide-react";
import { useTable } from "../../../state";
import { CardSort, CardView } from "../Utils/CardList";
import { byText, CARD_COLORS, placeText } from "../Utils/cardModel";
import SelectCards from "../Utils/SelectCards";
import { IDigitalTwinState, ISensorState } from "./GeolocationContainer";
import { findOutStatus, statusTag } from "./statusTools";
import { IOrgOfGroupsManaged } from "../TableColumns/orgsOfGroupsManagedColumns";
import { ISelectOrgOfGroupsManaged } from "../TableColumns/selectOrgOfGroupsManagedColumns";

const SORTS: CardSort<ISelectOrgOfGroupsManaged>[] = [{ label: "By name", compare: byText((o) => o.name) }];
const card = (o: ISelectOrgOfGroupsManaged): CardView => ({
    title: o.name,
    icon: <Landmark size={22} />,
    color: CARD_COLORS.blue,
    lines: [{ icon: <MapPin size={14} />, text: placeText(o) }],
    tags: [statusTag(o.status)],
});

interface SelectOrgOfGroupsManagedProps {
    backToMap: () => void;
    orgSelected: IOrgOfGroupsManaged | null;
    giveOrgOfGroupsManagedSelected: (orgManaged: IOrgOfGroupsManaged) => void;
    digitalTwinsState: IDigitalTwinState[];
    sensorsState: ISensorState[];
}

const SelectOrgOfGroupsManaged: FC<SelectOrgOfGroupsManagedProps> = ({
    backToMap,
    giveOrgOfGroupsManagedSelected,
    orgSelected,
    digitalTwinsState,
    sensorsState,
}) => {
    const orgs = useTable("orgsOfGroupsViewable");
    // with their state when it was opened
    const [items] = useState<ISelectOrgOfGroupsManaged[]>(() =>
        orgs.map((org) => ({
            ...org,
            status: findOutStatus(
                digitalTwinsState.filter((s) => s.orgId === org.id),
                sensorsState.filter((s) => s.orgId === org.id),
            ),
        })),
    );
    return (
        <SelectCards
            title="Select organization"
            items={items}
            keyOf={(o) => o.id}
            card={card}
            sorts={SORTS}
            itemName="organization"
            initial={items.find((o) => o.id === orgSelected?.id)}
            onAccept={([selected]) => {
                const org = orgs.find((o) => o.id === selected.id);
                if (org) giveOrgOfGroupsManagedSelected(org);
                backToMap();
            }}
            onCancel={backToMap}
        />
    );
};

export default SelectOrgOfGroupsManaged;
