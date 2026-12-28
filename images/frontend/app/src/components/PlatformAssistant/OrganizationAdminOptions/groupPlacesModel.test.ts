import { describe, expect, it } from "vitest";
import { GroupPlace, markOfFloor, markOfSite, markOfSpace, placesText, samePlaces, toggleFloor, toggleSite, toggleSpace, withoutPlaces } from "./groupPlacesModel";

const site = { id: "1" } as never;
const floors = [{ id: "10", buildingId: "1" }, { id: "11", buildingId: "1" }] as never[];
const spaces = [
    { id: "100", floorId: "10", buildingId: "1" },
    { id: "101", floorId: "10", buildingId: "1" },
    { id: "110", floorId: "11", buildingId: "1" },
] as never[];
const tree = { sites: [site], floors, spaces };
const other: GroupPlace = { buildingId: "2" };

describe("the places of a group", () => {
    it("marks a whole site, and takes a floor or a space out of it", () => {
        const whole = toggleSite(tree, [other, { spaceId: "100" }], site);
        expect(whole).toEqual([other, { buildingId: "1" }]);
        expect(markOfSpace(whole, spaces[2])).toBe("all");
        expect(toggleFloor(tree, whole, floors[1])).toEqual([other, { floorId: "10" }]);
        const less = toggleSpace(tree, whole, spaces[0]);
        expect(less).toEqual([other, { floorId: "11" }, { spaceId: "101" }]);
        expect(markOfFloor(tree, less, floors[0])).toBe("some");
        expect(markOfSite(tree, less, site)).toBe("some");
        expect(toggleSite(tree, whole, site)).toEqual([other]);
    });
    it("does not make a floor of all its spaces: it would have what is added later", () => {
        const both = toggleSpace(tree, toggleSpace(tree, [], spaces[0]), spaces[1]);
        expect(both).toEqual([{ spaceId: "100" }, { spaceId: "101" }]);
        expect(markOfFloor(tree, both, floors[0])).toBe("some");
        expect(toggleFloor(tree, both, floors[0])).toEqual([{ floorId: "10" }]);
        expect(toggleSpace(tree, both, spaces[1])).toEqual([{ spaceId: "100" }]);
    });
    it("knows when they are the same, and says them", () => {
        expect(samePlaces({ mode: "restricted", places: [{ floorId: "1" }, other] }, { mode: "restricted", places: [other, { floorId: "1" }] })).toBe(true);
        expect(samePlaces({ mode: "restricted", places: [{ floorId: "1" }] }, { mode: "restricted", places: [{ spaceId: "1" }] })).toBe(false);
        expect(samePlaces({ mode: "all", places: [other] }, { mode: "all", places: [] })).toBe(true);
        expect(placesText({ mode: "all", places: [] })).toBe("All");
        expect(placesText({ mode: "restricted", places: [other, { spaceId: "1" }, { spaceId: "2" }] })).toBe("1 site, 2 spaces");
        expect(withoutPlaces({ mode: "restricted", places: [] })).toBe(true);
    });
});
