import { describe, expect, it } from "vitest";
import { boundsOfChoice, boundsOfMap, buildMapPlaces, floorToEnter, placesOfOrg, seenInFloor, siteToEnter, spotOf, spotsOf, statusOfAssets } from "./mapPlaces";

const box = (x0: number, y0: number, x1: number, y1: number) => ({ type: "Polygon", coordinates: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]] });
const bounds = (x0: number, y0: number, x1: number, y1: number) => [[y0, x0], [y1, x1]];
const plan = (x: number) => ({ type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: box(x, 0, x + 10, 10) }] });
const site = (id: Id, name: string, x: number) => ({ id, name, kind: "building", geoJsonData: plan(x), outerBounds: bounds(x, 0, x + 10, 10) });
const floor = (id: Id, buildingId: Id, floorNumber: number, x: number) => ({ id, buildingId, floorNumber, geoJsonData: plan(x), outerBounds: bounds(x, 0, x + 10, 10) });
const space = (id: Id, floorId: Id, buildingId: Id, x: number) => ({ id, floorId, buildingId, featureIndex: id, name: `S${id}`, geometry: box(x, 0, x + 4, 4), outerBounds: bounds(x, 0, x + 4, 4) });

// organization 1 has a building with two floors and a land; organization 2, only the building
const tables = {
    orgs: [{ id: "1", buildingId: "1" }, { id: "2", buildingId: "1" }, { id: "3", buildingId: "1" }],
    groups: [{ id: "7", orgId: "1" }, { id: "8", orgId: "1" }, { id: "9", orgId: "2" }],
    rows: [
        { groupId: "7", siteIds: ["1", "2"], mode: "restricted", places: [{ spaceId: "100" }] },
        { groupId: "8", siteIds: ["1", "2"], mode: "restricted", places: [{ spaceId: "101" }, { floorId: "11" }, { buildingId: "2" }] },
        { groupId: "9", siteIds: ["1"], mode: "all", places: [] },
    ],
    buildings: [site("1", "Hall", 0), site("2", "Yard", 100)],
    floors: [floor("10", "1", 0, 0), floor("11", "1", 1, 0), floor("20", "2", 0, 100)],
    spaces: [space("100", "10", "1", 0), space("101", "10", "1", 5), space("200", "20", "2", 100)],
} as never as Parameters<typeof buildMapPlaces>[0];
const places = buildMapPlaces(tables);
const asset = (a: object) => ({ id: "1", orgId: "1", groupId: "7", nature: "physical", geolocationMode: "static", latitude: 2, longitude: 2, ...a }) as never;

describe("the places of the Geolocation page", () => {
    it("are those of the groups of the user, together", () => {
        const own = placesOfOrg(places, "1")!;
        expect(own.sites.map((s) => s.name)).toEqual(["Hall", "Yard"]);
        expect(own.floors.map((f) => [f.floor.id, f.whole, f.spaces.map((s) => s.id)])).toEqual([["10", false, ["100", "101"]], ["11", true, []], ["20", true, ["200"]]]);
        expect(placesOfOrg(places, "2")!.sites.map((s) => s.id)).toEqual(["1"]);
        expect(placesOfOrg(places, "3")).toMatchObject({ sites: [], floors: [] });
    });
    it("with a group chosen, are only its own", () => {
        const own = placesOfOrg(buildMapPlaces({ ...tables, groups: tables.groups.filter((g) => g.id === "7") }), "1")!;
        expect(own.sites.map((s) => s.name)).toEqual(["Hall"]);
        expect(own.floors.map((f) => [f.floor.id, f.spaces.map((s) => s.id)])).toEqual([["10", ["100"]]]);
    });
    it("an asset that stays is where it was put, or in all the floors of the site it is in", () => {
        expect(spotOf(places, asset({ floorId: "10", spaceId: "100" }))).toEqual({ siteId: "1", floorId: "10", spaceId: "100", outside: false });
        const nowhere = spotOf(places, asset({ floorId: null }));
        expect(nowhere).toEqual({ siteId: "1", floorId: null, spaceId: null, outside: false });
        expect(["10", "11"].map((id) => seenInFloor(nowhere, { id, buildingId: "1" }))).toEqual([true, true]);
        expect(seenInFloor(nowhere, { id: "20", buildingId: "2" })).toBe(false);
        // a land has only one floor: it is in it
        expect(spotOf(places, asset({ floorId: null, longitude: 102 }))).toEqual({ siteId: "2", floorId: "20", spaceId: "200", outside: false });
        // out of everything: with a marker, and of no site
        const out = spotOf(places, asset({ longitude: 50 }));
        expect(out).toEqual({ siteId: null, floorId: null, spaceId: null, outside: true });
        expect(seenInFloor(out, { id: "10", buildingId: "1" })).toBe(false);
        expect(spotOf(places, asset({ orgId: "3" }))).toMatchObject({ siteId: null, outside: true });
    });
    it("an asset that moves is where it is now", () => {
        const moving = (a: object) => spotOf(places, asset({ geolocationMode: "dynamic", floorId: "10", spaceId: "100", ...a }));
        expect(moving({ longitude: 6 })).toEqual({ siteId: "1", floorId: "10", spaceId: "101", outside: false });
        expect(moving({ longitude: 102 })).toEqual({ siteId: "2", floorId: "20", spaceId: "200", outside: false });
        expect(moving({ longitude: 50 })).toEqual({ siteId: "1", floorId: null, spaceId: null, outside: true });
    });
    it("a conceptual asset counts in the main site, without a place", () => {
        expect(spotOf(places, asset({ nature: "conceptual", latitude: 0, longitude: 0 }))).toEqual({ siteId: "1", floorId: null, spaceId: null, outside: false });
    });
    it("enters what has only one option", () => {
        const own = placesOfOrg(places, "1");
        expect(floorToEnter(own, "1")).toBeNull();
        expect(floorToEnter(own, "2")?.id).toBe("20");
        expect(siteToEnter(own)).toBeNull();
        expect(siteToEnter(placesOfOrg(places, "2"))?.id).toBe("1");
    });
    it("shows the choice: the sites, the site, the floor or the spaces of the group in it", () => {
        const of = (c: object) => boundsOfChoice(places, { orgId: "1", ...c });
        expect(of({})).toEqual(bounds(0, 0, 110, 10));
        expect(of({ siteId: "2" })).toEqual(bounds(100, 0, 110, 10));
        expect(of({ siteId: "1", floorId: "10" })).toEqual(bounds(0, 0, 10, 10));
        expect(of({ siteId: "1", floorId: "10", groupId: "7" })).toEqual(bounds(0, 0, 4, 4));
        expect(of({ siteId: "1", floorId: "11", groupId: "8" })).toEqual(bounds(0, 0, 10, 10));
        expect(of({ siteId: "1", floorId: "10", spaceId: "101", groupId: "7" })).toEqual(bounds(5, 0, 9, 4));
        expect(boundsOfChoice(places, { orgId: "3" })).toBeNull();
    });
    it("shows the sites and the markers, also a marker alone", () => {
        const sites = placesOfOrg(places, "1")!.sites;
        expect(boundsOfMap(sites, [])).toEqual(bounds(0, 0, 110, 10));
        expect(boundsOfMap(sites, [{ latitude: 28, longitude: -15 }])).toEqual([[0, -15.02], [28.02, 110]]);
        const [[south, west], [north, east]] = boundsOfMap([], [{ latitude: 28, longitude: -15 }])!;
        expect(north > south && east > west).toBe(true);
        expect(boundsOfMap([], [])).toBeNull();
    });
    it("the state of some assets is the worst one", () => {
        const [a, b] = [asset({ id: "1" }), asset({ id: "2" })];
        const twins = [{ assetId: "1", state: "pending" }, { assetId: "3", state: "alerting" }] as never;
        const sensors = [{ assetId: "2", state: "alerting" }] as never;
        expect(statusOfAssets([a], twins, sensors)).toBe("pending");
        expect(statusOfAssets([a, b], twins, sensors)).toBe("alerting");
        expect(statusOfAssets([], twins, sensors)).toBe("ok");
        expect(Object.keys(spotsOf(places, [a, b]))).toEqual(["1", "2"]);
    });
});
