// The places of the Geolocation page (docs/lugares_y_espacios.md §5): the sites, floors and spaces each organization
// has for the user (those of the groups of the user) and where each asset is. Pure: no React.
import { contains, PlaceShape } from "../../../tools/placeGeometry";
import { floorsOfGroup, GroupFloor, placeIn } from "../GroupAdminOptions/assetPlace";
import { GroupPlacesRow, markOfSite } from "../OrganizationAdminOptions/groupPlacesModel";
import { IAsset } from "../TableColumns/assetsColumns";
import { IBuilding } from "../TableColumns/buildingsColumns";
import { IFloor } from "../TableColumns/floorsColumns";
import { IGroupManaged } from "../TableColumns/groupsManagedColumns";
import { IOrgOfGroupsManaged } from "../TableColumns/orgsOfGroupsManagedColumns";
import { ISpace } from "../TableColumns/spaces";
import type { IDigitalTwinState, ISensorState } from "./GeolocationContainer";
import { findOutStatus } from "./statusTools";

export interface OrgPlaces {
    org: IOrgOfGroupsManaged;
    sites: IBuilding[];
    floors: GroupFloor[];
}

export interface MapPlaces {
    orgs: OrgPlaces[];
    floorsOfGroup: Record<Id, GroupFloor[]>;
}

const joined = (floors: GroupFloor[]): GroupFloor[] => {
    const byId = new Map<Id, GroupFloor>();
    for (const f of floors) {
        const had = byId.get(f.floor.id);
        const spaces = had ? [...had.spaces, ...f.spaces.filter((s) => !had.spaces.some((x) => x.id === s.id))] : f.spaces;
        byId.set(f.floor.id, { ...f, whole: f.whole || !!had?.whole, spaces });
    }
    return [...byId.values()];
};

export const buildMapPlaces = (tables: {
    orgs: IOrgOfGroupsManaged[];
    groups: IGroupManaged[];
    rows: GroupPlacesRow[];
    buildings: IBuilding[];
    floors: IFloor[];
    spaces: ISpace[];
}): MapPlaces => {
    const { orgs, groups, rows, buildings: sites, floors, spaces } = tables;
    const tree = { sites, floors, spaces };
    const byGroup: Record<Id, GroupFloor[]> = {};
    for (const g of groups) byGroup[g.id] = floorsOfGroup(rows.find((r) => r.groupId === g.id), sites, floors, spaces);
    return {
        floorsOfGroup: byGroup,
        orgs: orgs.map((org) => {
            const own = groups.filter((g) => g.orgId === org.id);
            const ownRows = rows.filter((r) => own.some((g) => g.id === r.groupId));
            return {
                org,
                // (also a site that has no floors yet)
                sites: sites
                    .filter((s) => ownRows.some((r) => r.siteIds.includes(s.id) && (r.mode === "all" || markOfSite(tree, r.places, s) !== "none")))
                    .sort((a, b) => a.name.localeCompare(b.name)),
                floors: joined(own.flatMap((g) => byGroup[g.id])),
            };
        }),
    };
};

export const placesOfOrg = (places: MapPlaces, orgId: Id | undefined): OrgPlaces | undefined => places.orgs.find((o) => o.org.id === orgId);
export const floorsOfSite = (own: OrgPlaces | undefined, siteId: Id | undefined): GroupFloor[] => own?.floors.filter((f) => f.site.id === siteId) ?? [];

// Where an asset is seen. floorId null: in all the floors of its site
export interface Spot {
    siteId: Id | null;
    floorId: Id | null;
    spaceId: Id | null;
    // it is out of every site: it has a marker on the map
    outside: boolean;
}

export const inBounds = (b: number[][] | null | undefined, lat: number, lon: number): boolean =>
    !!b && lat >= b[0][0] && lat <= b[1][0] && lon >= b[0][1] && lon <= b[1][1];

// An asset that stays is where it was put; one that moves, where it is now: its floor and space are only where it starts
export const spotOf = (places: MapPlaces, asset: IAsset): Spot => {
    const own = placesOfOrg(places, asset.orgId);
    const main = own?.sites.find((s) => s.id === own.org.buildingId) ?? own?.sites[0];
    if (!own || asset.nature === "conceptual") return { siteId: main?.id ?? null, floorId: null, spaceId: null, outside: false };
    const start = own.floors.find((f) => f.floor.id === asset.floorId);
    const moves = asset.geolocationMode === "dynamic";
    if (start && !moves) return { siteId: start.site.id, floorId: start.floor.id, spaceId: asset.spaceId ?? null, outside: false };

    const { latitude, longitude } = asset;
    const at = [start?.site, ...own.sites].find((s) => s && inBounds(s.outerBounds, latitude, longitude));
    // (one that stays out of the sites is of none of them; one that moves goes on counting in that where it starts)
    if (!at) return { siteId: moves ? (start?.site.id ?? main?.id ?? null) : null, floorId: null, spaceId: null, outside: true };
    // its own floor or, if the site has only one, that one: otherwise the floor is not known
    const floors = floorsOfSite(own, at.id);
    const floor = floors.find((f) => f === start) ?? (floors.length === 1 ? floors[0] : undefined);
    if (!floor || !contains(floor.floor.geoJsonData.features[0].geometry as PlaceShape, [longitude, latitude]))
        return { siteId: at.id, floorId: null, spaceId: null, outside: false };
    return { siteId: at.id, floorId: floor.floor.id, spaceId: placeIn(floor, { latitude, longitude })?.spaceId ?? null, outside: false };
};

export type Spots = Record<Id, Spot>;
export const spotsOf = (places: MapPlaces, assets: IAsset[]): Spots => Object.fromEntries(assets.map((a) => [a.id, spotOf(places, a)]));

export const seenInFloor = (spot: Spot | undefined, floor: { id: Id; buildingId: Id }): boolean =>
    spot?.siteId === floor.buildingId && (spot.floorId === null || spot.floorId === floor.id);

// the worst state of some assets
export const statusOfAssets = (assets: IAsset[], twins: IDigitalTwinState[], sensors: ISensorState[]): string => {
    const ids = new Set(assets.map((a) => a.id));
    return findOutStatus(
        twins.filter((t) => ids.has(t.assetId)),
        sensors.filter((s) => ids.has(s.assetId)),
    );
};

// What is chosen when a site is: also its floor, if it has only one (a land)
export const floorToEnter = (own: OrgPlaces | undefined, siteId: Id | undefined): IFloor | null => {
    const floors = floorsOfSite(own, siteId);
    return floors.length === 1 ? floors[0].floor : null;
};

// What is chosen without having been asked: the only site there is
export const siteToEnter = (own: OrgPlaces | undefined): IBuilding | null => (own?.sites.length === 1 ? own.sites[0] : null);

export const boundsOfAll = (bounds: (number[][] | null | undefined)[]): number[][] | null => {
    const all = bounds.filter((b): b is number[][] => !!b);
    if (!all.length) return null;
    return [
        [Math.min(...all.map((b) => b[0][0])), Math.min(...all.map((b) => b[0][1]))],
        [Math.max(...all.map((b) => b[1][0])), Math.max(...all.map((b) => b[1][1]))],
    ];
};

// around a marker, in degrees: one alone is not shown at the last zoom
const AROUND_MARKER = 0.02;

// What the map shows without a choice: the sites and the markers, or null if there is none
export const boundsOfMap = (sites: IBuilding[], markers: { latitude: number; longitude: number }[]): number[][] | null =>
    boundsOfAll([
        ...sites.map((s) => s.outerBounds),
        ...markers.map(({ latitude, longitude }) => [
            [latitude - AROUND_MARKER, longitude - AROUND_MARKER],
            [latitude + AROUND_MARKER, longitude + AROUND_MARKER],
        ]),
    ]);

// What the map shows for a choice: the space, the spaces of the group in the floor, the floor, the site or the sites of
// the organization
export const boundsOfChoice = (
    places: MapPlaces,
    choice: { orgId?: Id; siteId?: Id; floorId?: Id; spaceId?: Id; groupId?: Id },
): number[][] | null => {
    const own = placesOfOrg(places, choice.orgId);
    const site = own?.sites.find((s) => s.id === choice.siteId);
    const floor = own?.floors.find((f) => f.floor.id === choice.floorId);
    if (floor) {
        const space = floor.spaces.find((s) => s.id === choice.spaceId);
        if (space) return space.outerBounds;
        const ofGroup = choice.groupId === undefined ? undefined : places.floorsOfGroup[choice.groupId]?.find((f) => f.floor.id === floor.floor.id);
        if (ofGroup && !ofGroup.whole) return boundsOfAll(ofGroup.spaces.map((s) => s.outerBounds));
        return floor.floor.outerBounds ?? floor.site.outerBounds;
    }
    return site ? site.outerBounds : boundsOfAll((own?.sites ?? []).map((s) => s.outerBounds));
};
