import { describe, expect, it } from "vitest";
import { AssetGraph, GraphNode, NODE_KINDS, filteredGraph, treeRows } from "./assetGraphModel";
import { NO_PLACE_NAME, PlaceTables, assetsOfPlace, placeDropProblem, placeText, placesOfAssets, siblingPosition, withPlaces } from "./assetGraphPlaces";

const square = (x: number, y: number, size: number) => ({
    type: "Polygon",
    coordinates: [[[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]]],
});
const plan = (geometry: unknown) => ({ type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry }] });
const asset = (id: Id, more: object = {}) => ({ id, nature: "physical", context: "asset", geolocationMode: "static", latitude: 0, longitude: 0, floorId: null, spaceId: null, ...more });

const tables = (assets: object[]) =>
    ({
        assets,
        sites: [
            { id: "1", kind: "building", name: "Building C1", geoJsonData: plan(square(0, 0, 10)) },
            { id: "2", kind: "land", name: "Car park", geoJsonData: plan(square(100, 0, 10)) },
        ],
        floors: [
            { id: "10", buildingId: "1", floorNumber: 0, name: "Ground", geoJsonData: plan(square(0, 0, 10)) },
            { id: "11", buildingId: "1", floorNumber: 10, name: null, geoJsonData: plan(square(0, 0, 10)) },
            { id: "12", buildingId: "1", floorNumber: 2, name: null, geoJsonData: plan(square(0, 0, 10)) },
            { id: "20", buildingId: "2", floorNumber: 0, name: null, geoJsonData: plan(square(100, 0, 10)) },
        ],
        spaces: [
            { id: "100", floorId: "10", name: "Space 3", geometry: square(1, 1, 2) },
            { id: "101", floorId: "10", name: "Space 12", geometry: square(5, 5, 2) },
            { id: "200", floorId: "20", name: "North", geometry: square(101, 1, 3) },
        ],
    }) as unknown as PlaceTables;

const node = (nodeUid: string, more: Partial<GraphNode> = {}): GraphNode => ({ nodeUid, kind: "asset", name: nodeUid, props: {}, parentUid: null, position: 0, nature: "physical", ...more });
const graphOf = (nodes: GraphNode[]): AssetGraph => ({
    groupId: "7",
    nodes,
    edges: nodes.flatMap((n) => (n.parentUid ? [{ parentUid: n.parentUid, childUid: n.nodeUid, relation: "contains" as const, position: n.position }] : [])),
});
const drawn = (g: AssetGraph) => treeRows(g, new Set()).map((r) => `${"  ".repeat(r.depth)}${r.node.name}`);

describe("a place that is dragged", () => {
    const g = graphOf([
        node("a", { assetId: "1" }),
        node("sub", { assetId: "4", parentUid: "a", isSubasset: true }),
        node("b", { assetId: "2" }),
        node("c", { assetId: "3" }),
        node("group", { kind: "folder" }),
        node("inner", { kind: "folder", parentUid: "a" }),
    ]);
    const places = placesOfAssets(tables([asset("1", { floorId: "10", spaceId: "100" }), asset("2", { floorId: "12" }), asset("3", { floorId: "20" })]));
    const assets = (...uids: string[]) => g.nodes.filter((n) => uids.includes(n.nodeUid));

    it("takes the root assets in it, at any level, without their subassets nor those of other sites", () => {
        const whole = withPlaces(g, places);
        expect(assetsOfPlace(whole, "place:top:site-1").sort()).toEqual(["a", "b"]);
        expect(assetsOfPlace(whole, "place:top:site-1:floor-12")).toEqual(["b"]);
    });

    it("goes to a folder of the group or to the top, not into an asset", () => {
        expect(placeDropProblem(g, assets("a", "b"), "group")).toBeNull();
        expect(placeDropProblem(g, assets("a", "b"), null)).toBeNull();
        expect(placeDropProblem(g, assets("b"), "c")).toMatch(/folder of the group/);
        expect(placeDropProblem(g, assets("b"), "inner")).toMatch(/folder of the group/);
        expect(placeDropProblem(g, [], "group")).toMatch(/No asset/);
    });
});

describe("the place of each asset", () => {
    it("is the floor and space it was put in, without the floor in a land", () => {
        const places = placesOfAssets(tables([asset("1", { floorId: "10", spaceId: "100" }), asset("2", { floorId: "20", spaceId: "200" }), asset("3", { floorId: "12" })]));
        expect(placeText(places.get("1"))).toBe("Building C1 · Floor 0 · Ground · Space 3");
        expect(placeText(places.get("2"))).toBe("Car park · North");
        expect(placeText(places.get("3"))).toBe("Building C1 · Floor 2");
    });

    it("is that of its position when it has none, if it stays; the floor only when the site has one", () => {
        const places = placesOfAssets(
            tables([
                asset("1", { longitude: 102, latitude: 2 }),
                asset("2", { longitude: 2, latitude: 2 }),
                asset("3", { longitude: 50, latitude: 2 }),
                asset("4", { longitude: 102, latitude: 2, geolocationMode: "dynamic" }),
                asset("5", { longitude: 102, latitude: 2, nature: "conceptual" }),
            ]),
        );
        expect(placeText(places.get("1"))).toBe("Car park · North");
        expect(placeText(places.get("2"))).toBe("Building C1");
        expect(["3", "4", "5"].map((id) => places.has(id))).toEqual([false, false, false]);
    });
});

describe("the graph with the places", () => {
    const nodes = [
        node("hvac", { kind: "folder", nature: undefined }),
        node("labs", { kind: "folder", nature: undefined, position: 1 }),
        node("chiller", { assetId: "1", parentUid: "hvac" }),
        node("pump", { assetId: "9", parentUid: "chiller", isSubasset: true }),
        node("fancoil", { assetId: "2", parentUid: "hvac", position: 1 }),
        node("model", { assetId: "3", parentUid: "hvac", position: 2, nature: "conceptual" }),
        node("table", { assetId: "4", parentUid: "labs" }),
        node("van", { assetId: "5", parentUid: "labs", position: 1 }),
        node("barrier", { assetId: "6", position: 2 }),
    ];
    const graph = graphOf(nodes);
    const places = placesOfAssets(
        tables([
            asset("1", { floorId: "10", spaceId: "101" }),
            asset("9", { floorId: "11" }),
            asset("2", { floorId: "12" }),
            asset("3", { nature: "conceptual" }),
            asset("4", { floorId: "10", spaceId: "100" }),
            asset("5", { geolocationMode: "dynamic" }),
            asset("6", { floorId: "20", spaceId: "200" }),
        ]),
    );
    const whole = withPlaces(graph, places);

    it("draws them inside the folders, only those with an asset, and a site in each folder that has some there", () => {
        expect(drawn(whole)).toEqual([
            "Car park",
            "  North",
            "    barrier",
            "hvac",
            "  Building C1",
            "    Floor 0 · Ground",
            "      Space 12",
            "        chiller",
            "          pump",
            "    Floor 2",
            "      fancoil",
            "  model",
            "labs",
            "  Building C1",
            "    Floor 0 · Ground",
            "      Space 3",
            "        table",
            `  ${NO_PLACE_NAME}`,
            "    van",
        ]);
        expect(new Set(whole.nodes.map((n) => n.nodeUid)).size).toBe(whole.nodes.length);
        // an edge from the parent of each one
        expect(whole.edges).toHaveLength(whole.nodes.filter((n) => n.parentUid).length);
    });

    it("leaves a graph without places as it is", () => {
        expect(withPlaces(graph, new Map())).toBe(graph);
        const moving = graphOf([node("van", { assetId: "5" })]);
        expect(withPlaces(moving, places)).toBe(moving);
    });

    it("finds a place with what it holds, in every folder", () => {
        expect(drawn(filteredGraph(whole, "ground", new Set(NODE_KINDS)))).toEqual([
            "hvac",
            "  Building C1",
            "    Floor 0 · Ground",
            "      Space 12",
            "        chiller",
            "          pump",
            "labs",
            "  Building C1",
            "    Floor 0 · Ground",
            "      Space 3",
            "        table",
        ]);
    });

    it("drops the places that hold nothing of the kinds chosen", () => {
        expect(drawn(filteredGraph(whole, "", new Set(["folder"])))).toEqual(["hvac", "labs"]);
    });

    it("moves a node among those seen beside it", () => {
        // fancoil and chiller are in other places: the real siblings of model are not all beside it
        expect(siblingPosition(graph, whole, "fancoil", -1)).toBeNull();
        expect(siblingPosition(graph, whole, "labs", -1)).toBe(0);
        expect(siblingPosition(graph, graph, "model", -1)).toBe(1);
    });
});
