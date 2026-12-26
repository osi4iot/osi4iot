import { FC, useState } from "react";
import { Box } from "lucide-react";
import { CardSort, CardView } from "../Utils/CardList";
import { byText, CARD_COLORS } from "../Utils/cardModel";
import SelectCards from "../Utils/SelectCards";
import { IDigitalTwinState, ISensorState } from "./GeolocationContainer";
import { findOutStatus, statusTag } from "./statusTools";
import { IAsset } from "../TableColumns/assetsColumns";

const addStateToAsset = (
    asset: IAsset,
    digitalTwinsState: IDigitalTwinState[],
    sensorsState: ISensorState[],
) => {
    const digitalTwinsStateFiltered = digitalTwinsState.filter(digitalTwinState => digitalTwinState.assetId === asset.id);
    const sensorStateFiltered = sensorsState.filter(sensor => sensor.assetId === asset.id);
    const state = findOutStatus(digitalTwinsStateFiltered, sensorStateFiltered);
    const assetName = `Asset_${asset.assetUid}`;
    return { ...asset, assetName, state };
}

type AssetWithState = ReturnType<typeof addStateToAsset>;
const SORTS: CardSort<AssetWithState>[] = [{ label: "By description", compare: byText((a) => a.description) }];
const card = (a: AssetWithState): CardView => ({
    title: a.description || a.assetName,
    subtitle: a.assetName,
    icon: <Box size={22} />,
    color: CARD_COLORS.green,
    tags: [statusTag(a.state)],
});

interface SelectAssetProps {
    // those to choose from
    assets: IAsset[];
    backToMap: () => void;
    assetSelected: IAsset | null;
    giveAssetSelected: (asset: IAsset) => void;
    digitalTwinsState: IDigitalTwinState[];
    sensorsState: ISensorState[];
}

const SelectAsset: FC<SelectAssetProps> = ({ assets, backToMap, assetSelected, giveAssetSelected, digitalTwinsState, sensorsState }) => {
    // those there were when it was opened, with their state then
    const [items] = useState(() => assets.map((asset) => addStateToAsset(asset, digitalTwinsState, sensorsState)));
    return (
        <SelectCards
            title="Select asset"
            items={items}
            keyOf={(a) => a.id}
            card={card}
            sorts={SORTS}
            itemName="asset"
            initial={items.find((a) => a.id === assetSelected?.id)}
            onAccept={([selected]) => {
                const asset = assets.find((a) => a.id === selected.id);
                if (asset) giveAssetSelected(asset);
                backToMap();
            }}
            onCancel={backToMap}
        />
    );
};

export default SelectAsset;
