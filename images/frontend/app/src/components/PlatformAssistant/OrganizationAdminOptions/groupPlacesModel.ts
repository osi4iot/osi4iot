// The places of a group (docs/lugares_y_espacios.md): all those of its organization, or only some sites, floors and
// spaces. A whole site or floor includes what is added to it later; its spaces marked one by one do not. Pure: no React.
import { IBuilding } from "../TableColumns/buildingsColumns";
import { IFloor } from "../TableColumns/floorsColumns";
import { ISpace } from "../TableColumns/spaces";

export type GroupPlace = { buildingId: number } | { floorId: number } | { spaceId: number };

export interface GroupPlaces {
    mode: "all" | "restricted";
    places: GroupPlace[];
}

export interface GroupPlacesRow extends GroupPlaces {
    groupId: number;
    // those of its organization
    siteIds: number[];
}

export interface PlaceTree {
    sites: IBuilding[];
    floors: IFloor[];
    spaces: ISpace[];
}

export type Mark = "all" | "some" | "none";

const keyOf = (p: GroupPlace): string => Object.entries(p)[0].join(" ");
const has = (places: GroupPlace[], p: GroupPlace): boolean => places.some((x) => keyOf(x) === keyOf(p));

export const samePlaces = (a: GroupPlaces, b: GroupPlaces): boolean =>
    a.mode === b.mode && (a.mode === "all" || (a.places.length === b.places.length && a.places.every((p) => has(b.places, p))));

export const markOfSpace = (places: GroupPlace[], s: ISpace): Mark =>
    has(places, { spaceId: s.id }) || has(places, { floorId: s.floorId }) || has(places, { buildingId: s.buildingId }) ? "all" : "none";

export const markOfFloor = (tree: PlaceTree, places: GroupPlace[], f: IFloor): Mark => {
    if (has(places, { floorId: f.id }) || has(places, { buildingId: f.buildingId })) return "all";
    return tree.spaces.some((s) => s.floorId === f.id && has(places, { spaceId: s.id })) ? "some" : "none";
};

export const markOfSite = (tree: PlaceTree, places: GroupPlace[], site: IBuilding): Mark => {
    if (has(places, { buildingId: site.id })) return "all";
    return tree.floors.some((f) => f.buildingId === site.id && markOfFloor(tree, places, f) !== "none") ? "some" : "none";
};

const floorsOf = (tree: PlaceTree, siteId: number) => tree.floors.filter((f) => f.buildingId === siteId);
const spacesOf = (tree: PlaceTree, floorId: number) => tree.spaces.filter((s) => s.floorId === floorId);

// without a site and what is in it
const withoutSite = (tree: PlaceTree, places: GroupPlace[], siteId: number): GroupPlace[] => {
    const inside: GroupPlace[] = [
        { buildingId: siteId },
        ...floorsOf(tree, siteId).map((f) => ({ floorId: f.id })),
        ...tree.spaces.filter((s) => s.buildingId === siteId).map((s) => ({ spaceId: s.id })),
    ];
    return places.filter((p) => !has(inside, p));
};

export const toggleSite = (tree: PlaceTree, places: GroupPlace[], site: IBuilding): GroupPlace[] => {
    const rest = withoutSite(tree, places, site.id);
    return has(places, { buildingId: site.id }) ? rest : [...rest, { buildingId: site.id }];
};

export const toggleFloor = (tree: PlaceTree, places: GroupPlace[], floor: IFloor): GroupPlace[] => {
    // one floor less of the whole site: its other floors
    if (has(places, { buildingId: floor.buildingId })) {
        const others = floorsOf(tree, floor.buildingId).filter((f) => f.id !== floor.id);
        return [...withoutSite(tree, places, floor.buildingId), ...others.map((f) => ({ floorId: f.id }))];
    }
    const own = spacesOf(tree, floor.id).map((s) => ({ spaceId: s.id }));
    const rest = places.filter((p) => !has(own, p) && !has([{ floorId: floor.id }], p));
    return has(places, { floorId: floor.id }) ? rest : [...rest, { floorId: floor.id }];
};

export const toggleSpace = (tree: PlaceTree, places: GroupPlace[], space: ISpace): GroupPlace[] => {
    if (has(places, { spaceId: space.id })) return places.filter((p) => !has([{ spaceId: space.id }], p));
    const floor = tree.floors.find((f) => f.id === space.floorId);
    if (floor && markOfFloor(tree, places, floor) === "all") {
        // one space less of the whole floor: its other spaces
        const others = spacesOf(tree, floor.id).filter((s) => s.id !== space.id);
        return [...toggleFloor(tree, places, floor), ...others.map((s) => ({ spaceId: s.id }))];
    }
    return [...places, { spaceId: space.id }];
};

// restricted to nothing: it cannot be saved
export const withoutPlaces = (g: GroupPlaces | undefined): boolean => g?.mode === "restricted" && g.places.length === 0;

const counted = (n: number, one: string): string[] => (n === 0 ? [] : [`${n} ${n === 1 ? one : `${one}s`}`]);

// "All", "1 site, 3 spaces"
export const placesText = (g: GroupPlaces | undefined): string => {
    if (!g) return "";
    if (g.mode === "all") return "All";
    const n = (key: string) => g.places.filter((p) => key in p).length;
    return [...counted(n("buildingId"), "site"), ...counted(n("floorId"), "floor"), ...counted(n("spaceId"), "space")].join(", ") || "None";
};
