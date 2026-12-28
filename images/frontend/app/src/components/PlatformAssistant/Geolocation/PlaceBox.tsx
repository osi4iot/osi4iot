// Where the map is, over it: Site → Floor → Space → Asset, each one when the one before is chosen (the account and the
// organization are those of the session, and the group that of the menu of Home). On a narrow screen it goes under the search
// and starts folded: a button.
import { FC, useEffect, useRef } from "react";
import L from "leaflet";
import styled from "styled-components";
import { ChevronUp, MapPinned } from "lucide-react";
import { usePersistentState } from "../../../state/uiStore";
import { IAsset } from "../TableColumns/assetsColumns";
import { IBuilding } from "../TableColumns/buildingsColumns";
import { IFloor } from "../TableColumns/floorsColumns";
import { floorLabel } from "../PlatformAdminOptions/sitesModel";
import { floorsOfSite, floorToEnter, OrgPlaces, seenInFloor, Spots } from "./mapPlaces";

const NARROW = "(max-width: 900px)";

// (the search is centred over the map: beside it while there is room, and under it otherwise)
const Root = styled.div`
    position: absolute;
    z-index: 1000;
    top: 12px;
    right: 12px;
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    max-width: calc(100% - 88px);
    font: 400 13px Roboto, "Helvetica Neue", Arial, sans-serif;
    cursor: default;

    @media (max-width: 1300px) {
        top: 62px;
    }
`;

const Toggle = styled.button`
    height: 40px;
    max-width: 100%;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 0 12px;
    border: 1px solid #2f343a;
    border-radius: 20px;
    background: rgba(23, 25, 28, 0.92);
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35);
    color: #c7cbd1;
    font: inherit;
    cursor: pointer;

    span {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    &:hover {
        border-color: #4a515a;
    }
    &:focus-visible {
        outline: 2px solid #3d82f0;
        outline-offset: 2px;
    }
    svg {
        flex: none;
    }
`;

const Panel = styled.div`
    width: 250px;
    max-width: 100%;
    box-sizing: border-box;
    display: flex;
    gap: 4px;
    padding: 8px 4px 8px 10px;
    border: 1px solid #2f343a;
    border-radius: 12px;
    background: rgba(23, 25, 28, 0.92);
    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35);

    .fields {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 6px;
    }
    label {
        display: flex;
        align-items: center;
        gap: 8px;
        color: #9aa1aa;
    }
    label span {
        width: 36px;
        flex: none;
    }
    select {
        flex: 1;
        min-width: 0;
        height: 30px;
        padding: 0 4px;
        border: 1px solid #2f343a;
        border-radius: 6px;
        background: #0c0d0f;
        color: white;
        font: inherit;
        text-overflow: ellipsis;
        cursor: pointer;
    }
    select:focus-visible,
    button:focus-visible {
        outline: 2px solid #3d82f0;
        outline-offset: 1px;
    }
    button {
        width: 26px;
        height: 30px;
        flex: none;
        padding: 0;
        border: none;
        background: none;
        color: #9aa1aa;
        cursor: pointer;
    }
    @media (max-width: 900px) {
        select,
        button {
            height: 36px;
        }
    }
`;

const COLOR_OF_STATUS: Record<string, string> = { pending: "#f79520", alerting: "#ff4040" };

interface Choice {
    id: number;
    label: string;
    status: string;
}

// Each option with its state
const Field: FC<{ label: string; none: string; choices: Choice[]; value: number | null; onChange: (id: number | null) => void }> = ({
    label,
    none,
    choices,
    value,
    onChange,
}) => {
    const chosen = choices.find((choice) => choice.id === value);
    return (
        <label>
            <span>{label}</span>
            <select
                value={chosen?.id ?? ""}
                style={{ color: COLOR_OF_STATUS[chosen?.status ?? ""] }}
                onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}
            >
                <option value="" style={{ color: "white" }}>
                    {none}
                </option>
                {choices.map((choice) => (
                    <option key={choice.id} value={choice.id} style={{ color: COLOR_OF_STATUS[choice.status] ?? "white" }}>
                        {choice.label}
                        {choice.status === "ok" ? "" : ` (${choice.status})`}
                    </option>
                ))}
            </select>
        </label>
    );
};

interface PlaceBoxProps {
    own: OrgPlaces | undefined;
    spots: Spots;
    // those that may be chosen: the root ones, with a position
    assets: IAsset[];
    // the state of the assets that pass the test, the subassets included
    statusOf: (test: (asset: IAsset) => boolean) => string;
    site: IBuilding | null;
    floor: IFloor | null;
    spaceId: number | null;
    asset: IAsset | null;
    selectPlace: (site: IBuilding | null, floor: IFloor | null) => void;
    selectSpace: (spaceId: number | null) => void;
    selectAsset: (asset: IAsset | null) => void;
}

const PlaceBox: FC<PlaceBoxProps> = ({ own, spots, assets, statusOf, site, floor, spaceId, asset, selectPlace, selectSpace, selectAsset }) => {
    const [open, setOpen] = usePersistentState("home.placeBoxOpen", () => !window.matchMedia?.(NARROW).matches);
    // what is done on it is not of the map under it
    const root = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!root.current) return;
        L.DomEvent.disableClickPropagation(root.current);
        L.DomEvent.disableScrollPropagation(root.current);
    }, []);

    if (!own?.sites.length) return null;
    const floors = floorsOfSite(own, site?.id);
    const floorHere = floors.find((f) => f.floor.id === floor?.id);
    const space = floorHere?.spaces.find((s) => s.id === spaceId);
    const assetsHere = floorHere
        ? assets.filter((a) => seenInFloor(spots[a.id], floorHere.floor) && (!space || spots[a.id]?.spaceId === space.id))
        : [];

    return (
        <Root ref={root}>
            {!open ? (
                <Toggle type="button" aria-expanded={false} title="Choose a site, a floor, a space or an asset" onClick={() => setOpen(true)}>
                    <MapPinned size={16} aria-hidden="true" />
                    <span>{asset?.description || space?.name || [site?.name, floorHere && site?.kind !== "land" ? floorLabel(floorHere.floor) : ""].filter(Boolean).join(" · ") || "Sites"}</span>
                </Toggle>
            ) : (
                <Panel role="group" aria-label="Place on the map">
                    <div className="fields">
                        <Field
                            label="Site"
                            none="All the sites"
                            choices={own.sites.map((s) => ({ id: s.id, label: s.name, status: statusOf((a) => spots[a.id]?.siteId === s.id) }))}
                            value={site?.id ?? null}
                            onChange={(id) => selectPlace(own.sites.find((s) => s.id === id) ?? null, floorToEnter(own, id ?? undefined))}
                        />
                        {/* (a land has only its ground) */}
                        {site && (floors.length > 1 || site.kind !== "land") && (
                            <Field
                                label="Floor"
                                none={floors.length ? "Choose a floor" : "It has no floors"}
                                choices={floors.map((f) => ({ id: f.floor.id, label: floorLabel(f.floor), status: statusOf((a) => spots[a.id]?.floorId === f.floor.id) }))}
                                value={floorHere?.floor.id ?? null}
                                onChange={(id) => selectPlace(site, floors.find((f) => f.floor.id === id)?.floor ?? null)}
                            />
                        )}
                        {!!floorHere?.spaces.length && (
                            <Field
                                label="Space"
                                none="All the spaces"
                                choices={[...floorHere.spaces]
                                    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
                                    .map((s) => ({ id: s.id, label: s.name, status: statusOf((a) => spots[a.id]?.spaceId === s.id) }))}
                                value={space?.id ?? null}
                                onChange={selectSpace}
                            />
                        )}
                        {floorHere && (
                            <Field
                                label="Asset"
                                none={assetsHere.length ? "Choose an asset" : "There are no assets"}
                                choices={assetsHere.map((a) => ({ id: a.id, label: a.description || `Asset_${a.assetUid}`, status: statusOf((one) => one.id === a.id) }))}
                                value={asset?.id ?? null}
                                onChange={(id) => selectAsset(assetsHere.find((a) => a.id === id) ?? null)}
                            />
                        )}
                    </div>
                    <button type="button" aria-label="Fold" title="Fold" aria-expanded onClick={() => setOpen(false)}>
                        <ChevronUp size={16} aria-hidden="true" />
                    </button>
                </Panel>
            )}
        </Root>
    );
};

export default PlaceBox;
