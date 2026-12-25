// The place of an asset in its form (docs/lugares_y_espacios.md §5): its site, floor and space, among those of its
// group, and its position on the plan. What has only one option is not asked. A space chosen takes the asset to its
// middle, and the asset dragged to another space changes the space.
import { FC, useMemo, useState } from "react";
import { useTable } from "../../../state";
import { floorLabel } from "../PlatformAdminOptions/sitesModel";
import { IBuilding } from "../TableColumns/buildingsColumns";
import { IFloor } from "../TableColumns/floorsColumns";
import { ISpace } from "../TableColumns/spaces";
import { GroupPlacesRow } from "../OrganizationAdminOptions/groupPlacesModel";
import { AssetPlace, centreOf, corridorOf, firstPlace, floorsOfGroup, GroupFloor, movedTo, placeIn, Position } from "./assetPlace";
import PositionMap from "./PositionMap";

// the floors of a group, and where a new asset of it starts
export const useGroupFloors = (groupId: number): { floors: GroupFloor[]; first: AssetPlace | null } => {
    const sites = useTable("buildings") as IBuilding[];
    const floors = useTable("floors") as IFloor[];
    const spaces = useTable("spaces") as ISpace[];
    const row = (useTable("groupPlaces") as GroupPlacesRow[]).find((g) => g.groupId === groupId);
    const group = useTable("groupsManaged").find((g) => g.id === groupId);
    const siteId = useTable("orgsOfGroupsManaged").find((o) => o.id === group?.orgId)?.buildingId;
    return useMemo(() => {
        const own = floorsOfGroup(row, sites, floors, spaces);
        return { floors: own, first: firstPlace(own, { siteId, floorNumber: group?.floorNumber, featureIndex: group?.featureIndex }) };
    }, [row, sites, floors, spaces, siteId, group]);
};

const AssetPlaceField: FC<{
    floors: GroupFloor[];
    // null: it has a position, but it is not in what the group has
    place: AssetPlace | null;
    // null: none of its own yet
    position: Position | null;
    // where it goes without one
    fallback: Position | null;
    icon: string;
    onChange: (place: AssetPlace, position: Position) => void;
}> = ({ floors, place, position, fallback, icon, onChange }) => {
    const allSpaces = useTable("spaces") as ISpace[];
    const [refused, setRefused] = useState(false);
    // (an asset out of everything: the first floor is shown, without saying that it is there)
    const own = floors.find((f) => f.floor.id === place?.floorId);
    const current = own ?? floors[0];
    const spaces = useMemo(() => allSpaces.filter((s) => s.floorId === current?.floor.id), [allSpaces, current]);
    const available = useMemo(() => new Set(current?.spaces.map((s) => s.id)), [current]);
    if (!current) return null;
    const sites = [...new Map(floors.map((f) => [f.site.id, f.site])).values()];
    const siblings = floors.filter((f) => f.site.id === current.site.id);
    const out = !own || (place!.spaceId === null ? !own.whole : !own.spaces.some((s) => s.id === place!.spaceId));

    const go = (f: GroupFloor) => {
        const { place: to, position: p } = movedTo(f, position);
        setRefused(false);
        onChange(to, p);
    };
    const put = (p: Position): boolean => {
        const to = placeIn(current, p);
        setRefused(!to);
        if (to) onChange(to, p);
        return !!to;
    };
    const chooseSpace = (value: string) => {
        const spaceId = value === "" ? null : Number(value);
        setRefused(false);
        onChange({ floorId: current.floor.id, spaceId }, spaceId === null ? corridorOf(current) : centreOf(current, spaceId));
    };
    return (
        <>
            {sites.length > 1 && (
                <label>
                    Site
                    <select value={out ? "out" : current.site.id} onChange={(e) => go(floors.find((f) => f.site.id === Number(e.target.value))!)}>
                        {out && <option value="out" disabled>Out of the places of the group</option>}
                        {sites.map((s) => (
                            <option key={s.id} value={s.id}>
                                {s.name}
                            </option>
                        ))}
                    </select>
                </label>
            )}
            {siblings.length > 1 && (
                <label>
                    Floor
                    <select value={out ? "out" : current.floor.id} onChange={(e) => go(floors.find((f) => f.floor.id === Number(e.target.value))!)}>
                        {out && <option value="out" disabled>Out of the places of the group</option>}
                        {siblings.map((f) => (
                            <option key={f.floor.id} value={f.floor.id}>
                                {floorLabel(f.floor)}
                            </option>
                        ))}
                    </select>
                </label>
            )}
            {(out || current.spaces.length + (current.whole ? 1 : 0) > 1) && (
                <label>
                    Space
                    <select value={out ? "out" : (place!.spaceId ?? "")} onChange={(e) => chooseSpace(e.target.value)}>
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
            <PositionMap
                key={current.floor.id}
                plan={current.floor.geoJsonData}
                spaces={spaces}
                available={available}
                spaceId={out ? null : place!.spaceId}
                position={position ?? fallback ?? centreOf(current, out ? null : place!.spaceId)}
                given={position !== null}
                icon={icon}
                onChange={put}
            />
            {refused ? (
                <span className="error" role="alert">
                    The group does not have that place
                </span>
            ) : (
                <span className="hint">Drag the asset to its place, or click there.</span>
            )}
        </>
    );
};

export default AssetPlaceField;
