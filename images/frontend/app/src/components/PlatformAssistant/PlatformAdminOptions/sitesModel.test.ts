import { describe, expect, it } from "vitest";
import { areaOf, contains, labelFits, PlaceShape, pointIn } from "../../../tools/placeGeometry";
import { fileSummary, floorLabel, reportLines, sitesOf } from "./sitesModel";

const site = (id: Id, name: string) => ({ id, name, kind: "building" }) as never;
const floor = (id: Id, buildingId: Id, floorNumber: number, name: string | null = null) => ({ id, buildingId, floorNumber, name }) as never;
const file = (...properties: object[]) => JSON.stringify({ type: "FeatureCollection", features: properties.map((p) => ({ type: "Feature", properties: p })) });

describe("the sites of the platform", () => {
    const sites = [site("2", "Yard"), site("1", "Main hall")];
    const floors = [floor("10", "1", 0, "Ground"), floor("11", "1", 2), floor("12", "1", -1)];
    const spaces = [{ id: 5, floorId: "11", name: "Laboratory 3" }] as never;

    it("lists them by name, with the highest floor first", () => {
        expect(sitesOf(sites, floors, spaces).map((n) => [n.site.name, n.floors.map((f) => f.floorNumber)])).toEqual([
            ["Main hall", [2, 0, -1]],
            ["Yard", []],
        ]);
    });
    it("finds a floor by its name and by that of its spaces", () => {
        expect(sitesOf(sites, floors, spaces, "labo").map((n) => n.floors.map(floorLabel))).toEqual([["Floor 2"]]);
        expect(sitesOf(sites, floors, spaces, "ground").map((n) => n.floors.map(floorLabel))).toEqual([["Floor 0 · Ground"]]);
        expect(sitesOf(sites, floors, spaces, "yard")).toHaveLength(1);
        expect(sitesOf(sites, floors, spaces, "nothing")).toEqual([]);
    });
});

describe("the file of a site", () => {
    it("says what it has", () => {
        expect(fileSummary(file({}), "building").text).toBe("The outline of the building");
        expect(fileSummary(file({}, {}, {}), "land").text).toBe("Its outline and 2 spaces");
        expect(fileSummary(file({ kind: "building" }, { kind: "floor", floor: 0 }, { Kind: "Space", floor: 0 }), "building").text).toBe(
            "The whole site: 1 floor and 1 space",
        );
        expect(fileSummary("{", "building").ok).toBe(false);
        expect(fileSummary("{}", "building").ok).toBe(false);
    });
    it("says what it changes, and what is in use", () => {
        const r = reportLines(
            [
                { floorNumber: -1, isNew: true, kept: [], added: ["Parking"], removed: [] },
                {
                    floorNumber: 0,
                    isNew: false,
                    kept: ["A", "B"],
                    added: ["C"],
                    removed: [
                        { name: "D", groups: [], assets: [] },
                        { name: "E", groups: ["Maintenance"], assets: ["Pump"] },
                    ],
                },
            ],
            "building",
        );
        expect(r.used).toBe(true);
        expect(r.lines).toEqual([
            "Floor -1: new, with 1 space",
            "Floor 0: 2 spaces kept, 1 new (C)",
            "Floor 0: 1 space removed (D)",
            "Floor 0: E is removed and is in use (groups: Maintenance; assets: Pump)",
        ]);
        expect(reportLines([], "building")).toEqual({ lines: [], used: false });
    });
});

describe("the name of a space on the plan", () => {
    const L: PlaceShape = { type: "Polygon", coordinates: [[[0, 0], [10, 0], [10, 2], [2, 2], [2, 10], [0, 10], [0, 0]]] };
    it("is written when it is inside its shape", () => {
        expect(areaOf(L)).toBe(36);
        expect(contains(L, [5, 5])).toBe(false);
        expect(contains(L, pointIn(L))).toBe(true);
        const holed: PlaceShape = { type: "Polygon", coordinates: [[[0, 0], [9, 0], [9, 9], [0, 9], [0, 0]], [[1, 1], [6, 1], [6, 8], [1, 8], [1, 1]]] };
        expect(pointIn(holed)[0]).toBeGreaterThan(6);
        expect(labelFits(L, [5, 1], 8, 1)).toBe(true);
        expect(labelFits(L, [5, 1], 12, 1)).toBe(false);
        expect(labelFits(L, [1, 6], 4, 1)).toBe(false);
    });
});
