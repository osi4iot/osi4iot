import { FC, useMemo } from "react";
import { Gauge } from "lucide-react";
import { useTable } from "../../../state";
import { CardSort, CardView } from "../Utils/CardList";
import { byText, CARD_COLORS, optionFilter } from "../Utils/cardModel";
import SelectCards from "../Utils/SelectCards";
import { ISelectSensor } from "../TableColumns/selectSensorColumns";

const SORTS: CardSort<ISelectSensor>[] = [
    { label: "By description", compare: byText((s) => s.description) },
    { label: "By name", compare: byText((s) => s.name) },
];
const card = (s: ISelectSensor): CardView => ({
    title: s.description || s.name,
    subtitle: s.name,
    icon: <Gauge size={22} />,
    color: CARD_COLORS.amber,
    tags: s.type ? [{ label: s.type, color: CARD_COLORS.grey, title: "Sensor type" }] : [],
});

interface SelectSensorProps {
    backToTable: () => void;
    giveSelectedSensor: (selectedSensor: ISelectSensor | null) => void;
}

const SelectSensor: FC<SelectSensorProps> = ({ backToTable, giveSelectedSensor }) => {
    const table = useTable("sensors");
    const sensors = useMemo(() => table.map((s) => ({ ...s, name: `Sensor_${s.sensorUid}` }) as unknown as ISelectSensor), [table]);
    const groups = useTable("groupsManaged");
    const filters = useMemo(() => {
        const names = new Map(groups.map((g) => [Number(g.id), g.name]));
        return optionFilter("Group", "All the groups", sensors, (s) => s.groupId, (s) => names.get(Number(s.groupId)) ?? `Group ${s.groupId}`);
    }, [sensors, groups]);
    const back = (sensor: ISelectSensor | null) => {
        giveSelectedSensor(sensor);
        backToTable();
    };
    return (
        <SelectCards
            title="Select sensor"
            items={sensors}
            keyOf={(s) => s.id}
            card={card}
            sorts={SORTS}
            filters={filters}
            itemName="sensor"
            onAccept={([sensor]) => back(sensor)}
            onCancel={() => back(null)}
        />
    );
};

export default SelectSensor;
