// Where an asset is (docs/lugares_y_espacios.md §5): the floors and spaces its group has and, among them, the one of a
// position. The same rules as admin_api (components/place). Pure: no React.
import { areaOf, contains, PlaceShape, pointIn } from "../../../tools/placeGeometry";
import { GroupPlacesRow, markOfFloor, markOfSpace } from "../OrganizationAdminOptions/groupPlacesModel";
import { IBuilding } from "../TableColumns/buildingsColumns";
import { IAsset } from "../TableColumns/assetsColumns";
import { IFloor } from "../TableColumns/floorsColumns";
import { ISpace } from "../TableColumns/spaces";

export interface Position {
    latitude: number;
    longitude: number;
}

export interface GroupFloor {
    site: IBuilding;
    floor: IFloor;
    // the whole floor, or only these spaces of it
    whole: boolean;
    spaces: ISpace[];
}

// spaceId null: in the floor, out of its spaces (a corridor, a yard)
export interface AssetPlace {
    floorId: number;
    spaceId: number | null;
}

// the floors a group has, by site and with the lowest from the ground up first
export const floorsOfGroup = (group: GroupPlacesRow | undefined, sites: IBuilding[], floors: IFloor[], spaces: ISpace[]): GroupFloor[] => {
    if (!group) return [];
    const order = (f: IFloor) => (f.floorNumber >= 0 ? f.floorNumber : 1000 - f.floorNumber);
    return [...sites]
        .filter((s) => group.siteIds.includes(s.id))
        .sort((a, b) => a.name.localeCompare(b.name))
        .flatMap((site) =>
            floors
                .filter((f) => f.buildingId === site.id && f.geoJsonData?.features?.length)
                .sort((a, b) => order(a) - order(b))
                .map((floor): GroupFloor => {
                    const whole = group.mode === "all" || markOfFloor({ sites, floors, spaces }, group.places, floor) === "all";
                    const own = spaces.filter((s) => s.floorId === floor.id && (whole || markOfSpace(group.places, s) === "all"));
                    return { site, floor, whole, spaces: own.sort((a, b) => a.featureIndex - b.featureIndex) };
                }),
        )
        .filter((f) => f.whole || f.spaces.length > 0);
};

const outlineOf = (f: GroupFloor) => f.floor.geoJsonData.features[0].geometry as PlaceShape;
const at = ([longitude, latitude]: number[]): Position => ({ latitude, longitude });

// The place of a position in a floor: the smallest space that contains it (a hall may surround rooms) or, if the group
// has the whole floor, the floor; null: out of what the group has
export const placeIn = (f: GroupFloor, p: Position): AssetPlace | null => {
    const point = [p.longitude, p.latitude];
    const inside = f.spaces.filter((s) => contains(s.geometry, point)).sort((a, b) => areaOf(a.geometry) - areaOf(b.geometry));
    if (inside.length) return { floorId: f.floor.id, spaceId: inside[0].id };
    return f.whole && contains(outlineOf(f), point) ? { floorId: f.floor.id, spaceId: null } : null;
};

export const centreOf = (f: GroupFloor, spaceId: number | null): Position => {
    const space = f.spaces.find((s) => s.id === spaceId);
    return at(pointIn(space ? space.geometry : outlineOf(f)));
};

// A point of the floor out of its spaces, the nearest to its middle; its middle, if they fill it
export const corridorOf = (f: GroupFloor): Position => {
    const outline = outlineOf(f);
    const [x0, y0] = pointIn(outline);
    const ring = (outline.type === "Polygon" ? outline.coordinates : outline.coordinates.flat()).flat();
    const reach = (k: 0 | 1, c: number) => ring.reduce((m, p) => Math.max(m, Math.abs(p[k] - c)), 0);
    const [dx, dy] = [reach(0, x0), reach(1, y0)];
    const N = 30;
    const steps: number[][] = [];
    for (let i = -N; i <= N; i++) for (let j = -N; j <= N; j++) steps.push([i, j]);
    steps.sort((a, b) => Math.hypot(a[0], a[1]) - Math.hypot(b[0], b[1]));
    const found = steps
        .map(([i, j]) => [x0 + (i * dx) / N, y0 + (j * dy) / N])
        .find((p) => contains(outline, p) && !f.spaces.some((s) => contains(s.geometry, p)));
    return at(found ?? [x0, y0]);
};

// An asset taken to a floor: where it is, if that is also in it (the floors of a building are one above another), or in
// the middle of the floor or of the first space the group has there
export const movedTo = (f: GroupFloor, p: Position | null): { place: AssetPlace; position: Position } => {
    const same = p ? placeIn(f, p) : null;
    if (same && p) return { place: same, position: p };
    if (!f.whole) return { place: { floorId: f.floor.id, spaceId: f.spaces[0].id }, position: centreOf(f, f.spaces[0].id) };
    const position = centreOf(f, null);
    return { place: placeIn(f, position) ?? { floorId: f.floor.id, spaceId: null }, position };
};

// Where a new asset starts: the floor and the space the group has as its first ones (admin_api keeps them in its floor
// number and feature index, of the main site of the organization)
export const firstPlace = (floors: GroupFloor[], first: { siteId?: number; floorNumber?: number; featureIndex?: number }): AssetPlace | null => {
    const f = floors.find((x) => x.site.id === first.siteId && x.floor.floorNumber === first.floorNumber) ?? floors[0];
    if (!f) return null;
    const space = f.spaces.find((s) => s.featureIndex === first.featureIndex) ?? (f.whole ? undefined : f.spaces[0]);
    // (the middle of a whole floor may be in one of its spaces)
    return space ? { floorId: f.floor.id, spaceId: space.id } : (placeIn(f, centreOf(f, null)) ?? { floorId: f.floor.id, spaceId: null });
};

// what is drawn at one point of a plan: the first one gives its icon
export type AssetsAtPoint = IAsset[];

// The assets already in a floor (or, without floors, in a building: floorId null), those that share a position together:
// a subasset without one of its own has that of its root asset, which goes first. One without a floor is seen if its
// position is in the outline.
export const assetsOnPlan = (assets: IAsset[], orgId: number | undefined, floorId: number | null, outline: PlaceShape, exceptId?: number): AssetsAtPoint[] => {
    const points = new Map<string, IAsset[]>();
    for (const a of assets) {
        if (a.orgId !== orgId || a.id === exceptId || a.nature === "conceptual" || (a.context && a.context !== "asset")) continue;
        if (!a.latitude && !a.longitude) continue;
        if (a.floorId && floorId !== null ? a.floorId !== floorId : !contains(outline, [a.longitude, a.latitude])) continue;
        const key = `${a.latitude.toFixed(7)} ${a.longitude.toFixed(7)}`;
        points.set(key, [...(points.get(key) ?? []), a]);
    }
    return [...points.values()].map((list) => list.sort((a, b) => Number(!!a.parentAssetId) - Number(!!b.parentAssetId) || a.id - b.id));
};
