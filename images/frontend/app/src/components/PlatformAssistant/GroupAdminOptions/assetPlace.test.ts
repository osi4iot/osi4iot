import { describe, expect, it } from "vitest";
import { assetsOnPlan, centreOf, corridorOf, firstPlace, floorsOfGroup, movedTo, placeIn } from "./assetPlace";

const box = (x0: number, y0: number, x1: number, y1: number) => ({ type: "Polygon", coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]] });
const plan = { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: box(0, 0, 10, 10) }] };
const sites = [{ id: "1", name: "Hall", kind: "building" }, { id: "2", name: "Of others", kind: "building" }] as never[];
const floors = [
    { id: "11", buildingId: "1", floorNumber: 1, geoJsonData: plan },
    { id: "10", buildingId: "1", floorNumber: 0, geoJsonData: plan },
    { id: "9", buildingId: "1", floorNumber: -1, geoJsonData: plan },
    { id: "20", buildingId: "2", floorNumber: 0, geoJsonData: plan },
] as never[];
const spaces = [
    // a hall around a room
    { id: "100", floorId: "10", buildingId: "1", featureIndex: 1, geometry: box(0, 0, 10, 8) },
    { id: "101", floorId: "10", buildingId: "1", featureIndex: 2, geometry: box(1, 1, 3, 3) },
    { id: "110", floorId: "11", buildingId: "1", featureIndex: 1, geometry: box(0, 0, 4, 4) },
] as never[];
const at = (longitude: number, latitude: number) => ({ latitude, longitude });
const group = (mode: "all" | "restricted", places: object[] = []) => floorsOfGroup({ groupId: "7", siteIds: ["1"], mode, places } as never, sites, floors, spaces);

describe("the place of an asset", () => {
    it("is among those of its group", () => {
        expect(group("all").map((f) => [f.floor.id, f.whole, f.spaces.length])).toEqual([["10", true, 2], ["11", true, 1], ["9", true, 0]]);
        expect(group("restricted", [{ spaceId: "101" }, { floorId: "9" }]).map((f) => [f.floor.id, f.whole, f.spaces.length])).toEqual([["10", false, 1], ["9", true, 0]]);
        expect(floorsOfGroup(undefined, sites, floors, spaces)).toEqual([]);
    });
    it("is the smallest space of a position, or the floor if the group has it whole", () => {
        const [whole] = group("all");
        expect(placeIn(whole, at(2, 2))).toEqual({ floorId: "10", spaceId: "101" });
        expect(placeIn(whole, at(5, 5))).toEqual({ floorId: "10", spaceId: "100" });
        expect(placeIn(whole, at(5, 9))).toEqual({ floorId: "10", spaceId: null });
        expect(placeIn(whole, at(11, 5))).toBeNull();
        const [some] = group("restricted", [{ spaceId: "101" }]);
        expect(placeIn(some, at(5, 5))).toBeNull();
    });
    it("keeps its position in another floor when it can be there", () => {
        const [, first] = group("all");
        expect(movedTo(first, at(2, 2))).toEqual({ place: { floorId: "11", spaceId: "110" }, position: at(2, 2) });
        const [some] = group("restricted", [{ spaceId: "101" }]);
        const moved = movedTo(some, at(9, 9));
        expect(moved.place).toEqual({ floorId: "10", spaceId: "101" });
        expect(placeIn(some, moved.position)).toEqual(moved.place);
    });
    it("out of the spaces of a floor is really out of them", () => {
        const [whole] = group("all");
        expect(placeIn(whole, centreOf(whole, null))?.spaceId).toBe("100");
        expect(placeIn(whole, corridorOf(whole))).toEqual({ floorId: "10", spaceId: null });
    });
    it("starts in the first one of the group", () => {
        expect(firstPlace(group("restricted", [{ floorId: "9" }, { spaceId: "101" }]), { siteId: "1", floorNumber: 0, featureIndex: 2 })).toEqual({ floorId: "10", spaceId: "101" });
        expect(firstPlace(group("restricted", [{ spaceId: "110" }]), {})).toEqual({ floorId: "11", spaceId: "110" });
        expect(firstPlace([], {})).toBeNull();
    });
});

describe("the assets already on a plan", () => {
    const asset = (id: Id, longitude: number, o = {}) => ({ id, orgId: "1", longitude, latitude: 5, floorId: "10", ...o });
    const seen = (floorId: Id | null, exceptId?: Id) =>
        assetsOnPlan(
            [
                asset("2", 3, { parentAssetId: "9" }),
                asset("9", 3),
                asset("3", 4, { floorId: "11" }),
                asset("4", 5, { floorId: null }),
                asset("5", 50, { floorId: null }),
                asset("6", 6, { nature: "conceptual" }),
                asset("7", 7, { context: "group" }),
                asset("8", 8, { orgId: "2" }),
                asset("10", 0, { latitude: 0 }),
            ] as never[],
            "1",
            floorId,
            box(0, 0, 10, 10) as never,
            exceptId,
        ).map((list) => list.map((a) => a.id));
    it("are those of the floor, the root asset first where several share a position", () => {
        expect(seen("10")).toEqual([["9", "2"], ["4"]]);
        expect(seen("10", "9")).toEqual([["2"], ["4"]]);
    });
    it("without floors, all those of the building", () => {
        expect(seen(null)).toEqual([["9", "2"], ["3"], ["4"]]);
    });
});
