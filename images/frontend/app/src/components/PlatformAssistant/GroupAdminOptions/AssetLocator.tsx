// The place of an asset, on a large map over the tree or the graph of the page (docs/lugares_y_espacios.md §5): its
// site, floor and space, among those of its group, and its position on the plan, where the assets already there are
// drawn too. The site and the floor are always said, also when the group has only one. A space chosen takes the asset to its middle, and the asset dragged
// to another space changes the space. Nothing changes in the form until it is accepted.
import { FC, useEffect, useMemo, useRef, useState } from "react";
import styled from "styled-components";
import { useTable } from "../../../state";
import { PlaceShape } from "../../../tools/placeGeometry";
import { panelColors as c } from "../DigitalTwin3DViewer/AssistantPanel/controls";
import { floorLabel } from "../PlatformAdminOptions/sitesModel";
import { IAsset } from "../TableColumns/assetsColumns";
import { IBuilding } from "../TableColumns/buildingsColumns";
import { IFloor } from "../TableColumns/floorsColumns";
import { ISpace } from "../TableColumns/spaces";
import { GroupPlacesRow } from "../OrganizationAdminOptions/groupPlacesModel";
import { AssetPlace, assetsOnPlan, centreOf, corridorOf, firstPlace, floorsOfGroup, GroupFloor, movedTo, placeIn, Position } from "./assetPlace";
import PositionMap from "./PositionMap";

// the floors of a group, and where a new asset of it starts
export const useGroupFloors = (groupId: Id): { floors: GroupFloor[]; first: AssetPlace | null } => {
    const sites = useTable("buildings") as IBuilding[];
    const floors = useTable("floors") as IFloor[];
    const spaces = useTable("spaces") as ISpace[];
    const row = (useTable("groupPlaces") as GroupPlacesRow[]).find((g) => g.groupId === groupId);
    const group = useTable("groupsManaged").find((g) => g.id === groupId);
    const siteId = useTable("orgsOfGroupsManaged").find((o) => o.id === group?.orgId)?.buildingId ?? undefined;
    return useMemo(() => {
        const own = floorsOfGroup(row, sites, floors, spaces);
        return { floors: own, first: firstPlace(own, { siteId, floorNumber: group?.floorNumber, featureIndex: group?.featureIndex }) };
    }, [row, sites, floors, spaces, siteId, group]);
};

const Panel = styled.div`
    position: absolute;
    inset: 0;
    z-index: 10;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px;
    box-sizing: border-box;
    border: 1px solid ${c.border};
    border-radius: 8px;
    background: ${c.surfaceSolid};
    outline: none;

    h2 {
        font-size: 15px;
        margin: 0;
        margin-right: auto;
    }
    .bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px 14px;
    }
    label {
        display: flex;
        align-items: center;
        gap: 6px;
        color: ${c.textMuted};
    }
    select {
        max-width: 260px;
    }
    .map {
        flex: 1;
        min-height: 0;
        border: 1px solid ${c.border};
        border-radius: 6px;
    }
    button.primary {
        color: white;
        background: ${c.accentStrong};
        border-color: ${c.accentStrong};
    }
    button.primary:hover:not(:disabled) {
        background: ${c.accentHover};
    }
    .said {
        margin-right: auto;
        color: ${c.textMuted};
    }
    .error {
        color: ${c.danger};
    }
`;

export interface Located {
    // null: the organization has no floors, or it is out of the places of the group
    place: AssetPlace | null;
    position: Position;
}

const AssetLocator: FC<{
    name: string;
    orgId: Id | undefined;
    // the asset changed: it is not among the others
    assetId?: Id;
    floors: GroupFloor[];
    // without floors: the plan of the building, where it has a middle
    building?: IBuilding;
    // null: it has a position, but it is not in what the group has
    place: AssetPlace | null;
    // null: none of its own yet
    position: Position | null;
    // where it goes without one
    fallback: Position | null;
    icon: string;
    iconRadio: number;
    iconSizeFactor: number;
    // one that moves may start out of the places of the group
    moves: boolean;
    // null: nothing was changed
    onAccept: (located: Located | null) => void;
    onCancel: () => void;
}> = ({ name, orgId, assetId, floors, building, place: placeBefore, position: positionBefore, fallback, icon, iconRadio, iconSizeFactor, moves, onAccept, onCancel }) => {
    const allSpaces = useTable("spaces") as ISpace[];
    const assets = useTable("assets") as IAsset[];
    const [draft, setDraft] = useState<Located | null>(null);
    const [refused, setRefused] = useState(false);
    // the floor on the map when it was put out of it
    const [floorSeen, setFloorSeen] = useState<Id | null>(null);
    const panel = useRef<HTMLDivElement>(null);
    useEffect(() => panel.current?.focus(), []);
    const place = draft ? draft.place : placeBefore;
    const position = draft ? draft.position : positionBefore;
    // (an asset out of everything: the first floor is shown, without saying that it is there)
    const own = floors.find((f) => f.floor.id === place?.floorId);
    const current: GroupFloor | undefined = own ?? floors.find((f) => f.floor.id === floorSeen) ?? floors[0];
    const spaces = useMemo(() => allSpaces.filter((s) => s.floorId === current?.floor.id), [allSpaces, current]);
    const available = useMemo(() => new Set(current?.spaces.map((s) => s.id)), [current]);
    const plan = current ? current.floor.geoJsonData : building?.geoJsonData;
    const floorId = current?.floor.id ?? null;
    const others = useMemo(
        () => (plan ? assetsOnPlan(assets, orgId, floorId, plan.features[0].geometry as PlaceShape, assetId) : []),
        [assets, orgId, floorId, plan, assetId],
    );
    if (!plan) return null;
    const sites = [...new Map(floors.map((f) => [f.site.id, f.site])).values()];
    const siblings = floors.filter((f) => f.site.id === current?.site.id);
    const out = !!current && (!own || !place || (place.spaceId === null ? !own.whole : !own.spaces.some((s) => s.id === place.spaceId)));
    const spaceId = out ? null : (place?.spaceId ?? null);
    const seen = position ?? fallback ?? (current ? centreOf(current, spaceId) : { latitude: building!.latitude, longitude: building!.longitude });

    const go = (f: GroupFloor) => {
        setRefused(false);
        setDraft(movedTo(f, position));
    };
    const put = (p: Position): boolean => {
        const to = current ? placeIn(current, p) : null;
        const allowed = !current || !!to || moves;
        setRefused(!allowed);
        if (allowed) {
            setFloorSeen(current?.floor.id ?? null);
            setDraft({ place: to, position: p });
        }
        return allowed;
    };
    const chooseSpace = (f: GroupFloor, value: string) => {
        const id = value === "" ? null : value;
        setRefused(false);
        setDraft({ place: { floorId: f.floor.id, spaceId: id }, position: id === null ? corridorOf(f) : centreOf(f, id) });
    };
    // one without a position of its own is accepted where it is seen
    const accept = () => onAccept(draft ?? (position || out ? null : { place, position: seen }));
    return (
        <Panel ref={panel} tabIndex={-1} role="dialog" aria-label="Geolocate asset">
            <div className="bar">
                <h2>Geolocate: {name}</h2>
            {!current && building && (
                <>
                    <label>
                        Site
                        <select value="building" disabled>
                            <option value="building">{building.name}</option>
                        </select>
                    </label>
                    <label>
                        Floor
                        <select value="none" disabled>
                            <option value="none">The group has no floors</option>
                        </select>
                    </label>
                </>
            )}
            {current && (
                <label>
                    Site
                    <select value={out ? "out" : current.site.id} onChange={(e) => go(floors.find((f) => f.site.id === e.target.value)!)}>
                        {out && <option value="out" disabled>Out of the places of the group</option>}
                        {sites.map((s) => (
                            <option key={s.id} value={s.id}>
                                {s.name}
                            </option>
                        ))}
                    </select>
                </label>
            )}
            {current && (
                <label>
                    Floor
                    <select value={out ? "out" : current.floor.id} onChange={(e) => go(floors.find((f) => f.floor.id === e.target.value)!)}>
                        {out && <option value="out" disabled>Out of the places of the group</option>}
                        {siblings.map((f) => (
                            <option key={f.floor.id} value={f.floor.id}>
                                {floorLabel(f.floor)}
                            </option>
                        ))}
                    </select>
                </label>
            )}
            {current && (out || current.spaces.length + (current.whole ? 1 : 0) > 1) && (
                <label>
                    Space
                    <select value={out ? "out" : (spaceId ?? "")} onChange={(e) => chooseSpace(current, e.target.value)}>
                        {out && <option value="out" disabled>Out of the places of the group</option>}
                        {current.whole && <option value="">{current.spaces.length ? "Out of its spaces (a corridor, a yard…)" : "The whole floor"}</option>}
                        {current.spaces.map((s) => (
                            <option key={s.id} value={s.id}>
                                {s.name}
                            </option>
                        ))}
                    </select>
                </label>
            )}
            </div>
            <div className="map">
                <PositionMap
                    key={floorId ?? "building"}
                    plan={plan}
                    spaces={spaces}
                    available={current ? available : undefined}
                    spaceId={spaceId}
                    others={others}
                    position={seen}
                    given={position !== null}
                    icon={icon}
                    iconRadio={iconRadio}
                    iconSizeFactor={iconSizeFactor}
                    onChange={put}
                />
            </div>
            <div className="bar">
                {refused ? (
                    <span className="said error" role="alert">
                        The group does not have that place
                    </span>
                ) : (
                    <span className="said">
                        Drag the asset to its place, or click there{moves ? ": as it moves, it may start out of the plan" : ""}. In grey, the assets already there.
                    </span>
                )}
                <button type="button" onClick={onCancel}>
                    Cancel
                </button>
                <button type="button" className="primary" onClick={accept}>
                    Accept
                </button>
            </div>
        </Panel>
    );
};

export default AssetLocator;
