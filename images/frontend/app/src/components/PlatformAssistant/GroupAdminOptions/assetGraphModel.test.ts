import { describe, expect, it } from "vitest";
import { AssetGraph, GraphNode, countsOf, dropProblem, filteredRows, graphLayout, measuresOf, treeRows } from "./assetGraphModel";

const node = (nodeUid: string, kind: GraphNode["kind"], name: string, parentUid: string | null, over: Partial<GraphNode> = {}): GraphNode => ({
    nodeUid,
    kind,
    name,
    props: {},
    parentUid,
    position: 0,
    ...over,
});

// a taxi company with two taxis in folders, a device, a topic and a sensor, and a control room
const graph: AssetGraph = {
    groupId: 1,
    nodes: [
        node("nd_company", "asset", "Taxi company", null, { digitalTwinIds: [3] }),
        node("nd_north", "folder", "North", "nd_company"),
        node("nd_electric", "folder", "Electric", "nd_north"),
        node("nd_t1", "asset", "Taxi 0123", "nd_electric", { isSubasset: true }),
        node("nd_t2", "asset", "Taxi 0789", "nd_company", { isSubasset: true, position: 1 }),
        node("nd_dev", "device", "GPS 0123", "nd_t1"),
        node("nd_topic", "topic", "gps", "nd_dev"),
        node("nd_sensor", "sensor", "Position", "nd_topic"),
        node("nd_room", "asset", "Control room", null, { context: "virtual", position: 1 }),
        node("nd_free", "asset", "Bus 1", null, { position: 2 }),
    ],
    edges: [{ parentUid: "nd_t1", childUid: "nd_sensor", relation: "measures", position: 0 }],
};

describe("the asset graph of a group", () => {
    it("is a tree, depth first, in the order of each level, with the collapsed nodes closed", () => {
        expect(treeRows(graph, new Set()).map((r) => `${r.depth}:${r.node.name}`)).toEqual([
            "0:Taxi company",
            "1:North",
            "2:Electric",
            "3:Taxi 0123",
            "4:GPS 0123",
            "5:gps",
            "6:Position",
            "1:Taxi 0789",
            "0:Control room",
            "0:Bus 1",
        ]);
        const closed = treeRows(graph, new Set(["nd_north"]));
        expect(closed.map((r) => r.node.name)).toEqual(["Taxi company", "North", "Taxi 0789", "Control room", "Bus 1"]);
        expect(closed[1].hasChildren).toBe(true);
    });

    it("finds by name and kind, with the ancestors of what it finds", () => {
        const rows = filteredRows(graph, "0123", new Set(["asset"]));
        expect(rows.map((r) => r.node.name)).toEqual(["Taxi company", "North", "Electric", "Taxi 0123"]);
        expect(filteredRows(graph, "", new Set(["sensor"])).map((r) => r.node.name)).toContain("Position");
    });

    it("says at once where a node cannot be dropped", () => {
        // a free asset becomes a subasset, in a folder or under the root
        expect(dropProblem(graph, "nd_free", "nd_company")).toBeNull();
        expect(dropProblem(graph, "nd_free", "nd_electric")).toBeNull();
        // a subasset becomes a root asset
        expect(dropProblem(graph, "nd_t2", null)).toBeNull();
        expect(dropProblem(graph, "nd_north", null)).toMatch(/Only an asset/);
        expect(dropProblem(graph, "nd_company", "nd_free")).toMatch(/digital twin/);
        expect(dropProblem(graph, "nd_free", "nd_t1")).toMatch(/1 level/);
        expect(dropProblem(graph, "nd_north", "nd_electric")).toMatch(/inside itself/);
        expect(dropProblem(graph, "nd_room", "nd_company")).toMatch(/control room/i);
        expect(dropProblem(graph, "nd_free", "nd_room")).toMatch(/control room/i);
        expect(dropProblem(graph, "nd_dev", "nd_north")).toMatch(/folder cannot contain a device/);
    });

    it("knows what a sensor measures and counts the kinds", () => {
        expect(measuresOf(graph, "nd_t1").sensors.map((n) => n.name)).toEqual(["Position"]);
        expect(measuresOf(graph, "nd_sensor").assets.map((n) => n.name)).toEqual(["Taxi 0123"]);
        expect(countsOf(graph)).toMatchObject({ asset: 5, subassets: 2, folder: 2, device: 1, topic: 1, sensor: 1 });
    });

    it("places the graph a column per depth, each parent beside its children", () => {
        const places = graphLayout(graph);
        expect(places.get("nd_company")?.x).toBe(0);
        expect(places.get("nd_sensor")?.x).toBe(6 * 230);
        const t1 = places.get("nd_t1")!.y;
        const t2 = places.get("nd_t2")!.y;
        expect(places.get("nd_company")!.y).toBe((t1 + t2) / 2);
    });
});
