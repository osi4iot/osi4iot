import { describe, expect, it } from "vitest";
import { AssetGraph, GraphNode, addOptions, countsOf, dropProblem, filteredGraph, graphLayout, measuresAnother, measuresOf, nodeColor, treeRows, withNature, withTwinTopics, rootsOf, treeOf, openGraph, heldCounts, NODE_KINDS } from "./assetGraphModel";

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
    groupId: "1",
    nodes: [
        node("nd_company", "asset", "Taxi company", null, { digitalTwinIds: ["3"] }),
        node("nd_north", "folder", "North", "nd_company"),
        node("nd_electric", "folder", "Electric", "nd_north"),
        node("nd_t1", "asset", "Taxi 0123", "nd_electric", { isSubasset: true }),
        node("nd_t2", "asset", "Taxi 0789", "nd_company", { isSubasset: true, position: 1 }),
        node("nd_dev", "device", "GPS 0123", "nd_t1"),
        node("nd_topic", "topic", "gps", "nd_dev"),
        node("nd_sensor", "sensor", "Position", "nd_topic"),
        node("nd_room", "asset", "Control room", null, { context: "group", position: 1 }),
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

    it("finds by name and uid, with what is above what it finds", () => {
        const all = new Set(NODE_KINDS);
        const names = (g: AssetGraph) => treeRows(g, new Set()).map((r) => `${r.depth}:${r.node.name}`);
        expect(filteredGraph(graph, " ", all)).toBe(graph);
        const withUid = { ...graph, nodes: graph.nodes.map((n) => (n.nodeUid === "nd_sensor" ? { ...n, sensorUid: "sn77" } : n)) };
        expect(names(filteredGraph(withUid, "SN77", all)).at(-1)).toBe("6:Position");
        const found = filteredGraph(graph, "taxi 0123", all);
        expect(names(found)).toEqual(["0:Taxi company", "1:North", "2:Electric", "3:Taxi 0123"]);
        expect(found.edges.map((e) => e.childUid)).toEqual(["nd_north", "nd_electric", "nd_t1"]);
        expect(filteredGraph(graph, "nothing like it", all).nodes).toEqual([]);
    });

    it("leaves out a kind and hangs what it held from what stays above", () => {
        const g = filteredGraph(graph, "", new Set(["asset", "sensor"] as const));
        expect(treeRows(g, new Set()).map((r) => `${r.depth}:${r.node.name}`)).toEqual([
            "0:Taxi company",
            "1:Taxi 0123",
            "2:Position",
            "1:Taxi 0789",
            "0:Control room",
            "0:Bus 1",
        ]);
        expect(g.edges).toContainEqual(expect.objectContaining({ parentUid: "nd_t1", childUid: "nd_sensor", relation: "contains" }));
        // the graph itself is as it was
        expect(graph.nodes.find((n) => n.nodeUid === "nd_sensor")?.parentUid).toBe("nd_topic");
    });

    it("holds the topics of a digital twin in a node, not those of the devices", () => {
        const g = withTwinTopics({
            ...graph,
            nodes: [
                ...graph.nodes.map((n) => (n.nodeUid === "nd_topic" ? { ...n, topicType: "dev2pdb" } : n)),
                node("nd_sim", "topic", "sim2dtm", "nd_company", { topicType: "sim2dtm" }),
                node("nd_calc", "topic", "dtm2pdb_1", "nd_company", { topicType: "dtm2pdb" }),
                node("nd_mean", "sensor", "Mean speed", "nd_calc"),
            ],
            edges: [{ parentUid: "nd_company", childUid: "nd_sim", relation: "contains", position: 0 }],
        });
        const held = "twin-topics:nd_company";
        expect(g.nodes.filter((n) => n.group).map((n) => [n.nodeUid, n.name, n.parentUid])).toEqual([[held, "Digital twin topics", "nd_company"]]);
        const parent = (uid: string) => g.nodes.find((n) => n.nodeUid === uid)?.parentUid;
        expect([parent("nd_sim"), parent("nd_calc"), parent("nd_mean"), parent("nd_topic")]).toEqual([held, held, "nd_calc", "nd_dev"]);
        expect(g.edges.map((e) => `${e.parentUid}>${e.childUid}`).sort()).toEqual([`nd_company>${held}`, `${held}>nd_calc`, `${held}>nd_sim`]);
        expect(heldCounts(g).get(held)).toBe(3);
        // closed, nothing of it is seen; a search does not find the node itself
        const seen = openGraph(g, new Set([held])).nodes.map((n) => n.nodeUid);
        expect(seen).toContain(held);
        expect(seen).not.toContain("nd_sim");
        expect(filteredGraph(g, "digital twin", new Set(NODE_KINDS)).nodes).toEqual([]);
        expect(filteredGraph(g, "sim2dtm", new Set(NODE_KINDS)).nodes.map((n) => n.nodeUid)).toEqual(["nd_company", held, "nd_sim"]);
        expect(withTwinTopics({ ...graph, nodes: [node("a", "asset", "A", null)], edges: [] }).nodes).toHaveLength(1);
    });

    it("shows one root asset or folder alone, chosen by name", () => {
        expect(rootsOf(graph).map((n) => n.name)).toEqual(["Bus 1", "Control room", "Taxi company"]);
        expect(treeOf(graph, "nd_free").nodes.map((n) => n.name)).toEqual(["Bus 1"]);
        const company = treeOf(graph, "nd_company");
        expect(company.nodes).toHaveLength(8);
        expect(company.edges).toHaveLength(1);
        expect(treeOf(graph, null)).toBe(graph);
    });

    it("tells a sensor that measures an asset other than its own", () => {
        expect(measuresAnother(graph, "nd_sensor")).toBeNull();
        const other: AssetGraph = { ...graph, edges: [{ parentUid: "nd_company", childUid: "nd_sensor", relation: "measures", position: 0 }] };
        expect(measuresAnother(other, "nd_sensor")?.name).toBe("Taxi company");
    });

    it("gives each kind its colour, and a node its own", () => {
        const colors = ["nd_north", "nd_company", "nd_t1", "nd_dev", "nd_topic", "nd_sensor"].map((uid) => nodeColor(graph.nodes.find((n) => n.nodeUid === uid)!));
        expect(new Set(colors).size).toBe(6);
        expect(nodeColor(node("x", "asset", "x", null, { props: { color: "#123456" } }))).toBe("#123456");
    });

    it("says at once where a node cannot be dropped", () => {
        // a free asset becomes a subasset, in a folder or under the root
        expect(dropProblem(graph, "nd_free", "nd_company")).toBeNull();
        expect(dropProblem(graph, "nd_free", "nd_electric")).toBeNull();
        // a subasset becomes a root asset
        expect(dropProblem(graph, "nd_t2", null)).toBeNull();
        // a folder goes to the top: a folder of the group (its taxi becomes a root asset)
        expect(dropProblem(graph, "nd_north", null)).toBeNull();
        expect(dropProblem(graph, "nd_dev", null)).toMatch(/goes with its asset/);
        expect(dropProblem(graph, "nd_company", "nd_free")).toMatch(/digital twin/);
        expect(dropProblem(graph, "nd_free", "nd_t1")).toMatch(/1 level/);
        expect(dropProblem(graph, "nd_north", "nd_electric")).toMatch(/inside itself/);
        expect(dropProblem(graph, "nd_room", "nd_company")).toMatch(/control room/i);
        expect(dropProblem(graph, "nd_free", "nd_room")).toMatch(/control room/i);
        // the devices, topics and sensors go with their asset (stage G2)
        expect(dropProblem(graph, "nd_dev", "nd_north")).toMatch(/goes with its asset/);
        expect(dropProblem(graph, "nd_sensor", "nd_t2")).toMatch(/goes with its asset/);
    });

    it("moves a device topic only to another device of its asset (stage G2b)", () => {
        const g: AssetGraph = {
            ...graph,
            nodes: [
                ...graph.nodes.map((n) => (n.nodeUid === "nd_topic" ? { ...n, topicType: "dev2pdb_wt" } : n)),
                node("nd_tablet", "device", "Tablet 0123", "nd_t1", { position: 1 }),
                node("nd_dev2", "device", "GPS 0789", "nd_t2"),
                node("nd_twin", "topic", "sim2dtm", "nd_company", { topicType: "sim2dtm" }),
            ],
        };
        expect(dropProblem(g, "nd_topic", "nd_tablet")).toBeNull();
        expect(dropProblem(g, "nd_topic", "nd_dev2")).toMatch(/another device of its asset/);
        expect(dropProblem(g, "nd_topic", "nd_t1")).toMatch(/goes under a device/);
        expect(dropProblem(g, "nd_twin", "nd_dev2")).toMatch(/digital twin stays/);
    });

    it("keeps folders of the group above root assets and subassets of the nature of their root", () => {
        const course: AssetGraph = {
            groupId: "2",
            nodes: [
                node("nd_course", "folder", "Structures II", null),
                node("nd_block", "folder", "Dynamics", "nd_course"),
                node("nd_modal", "asset", "Modal analysis", "nd_block", { nature: "conceptual", digitalTwinIds: ["5"] }),
                node("nd_case", "asset", "Footbridge case", "nd_modal", { nature: "conceptual", isSubasset: true }),
                node("nd_energy", "asset", "Potential energy", null, { nature: "conceptual", digitalTwinIds: ["6"], position: 1 }),
                node("nd_lab", "asset", "Shaking table", null, { position: 2 }),
                node("nd_room", "asset", "Course room", null, { context: "group", position: 3 }),
            ],
            edges: [],
        };
        // a root asset with its digital twin into a folder of the group: still a root
        expect(dropProblem(course, "nd_energy", "nd_block")).toBeNull();
        expect(dropProblem(course, "nd_energy", "nd_course")).toBeNull();
        // a control room in folders of the group, never under an asset
        expect(dropProblem(course, "nd_room", "nd_course")).toBeNull();
        expect(dropProblem(course, "nd_room", "nd_modal")).toMatch(/control room/i);
        // the natures do not mix under a root
        expect(dropProblem(course, "nd_lab", "nd_modal")).toMatch(/nature/);
        // a folder of the group into an asset: its root assets would become subassets
        expect(dropProblem(course, "nd_block", "nd_lab")).toMatch(/digital twin/);
        expect(countsOf(course)).toMatchObject({ asset: 5, conceptual: 3, folder: 2 });
        expect(withNature(course, "conceptual").nodes.map((n) => n.name)).toEqual([
            "Structures II",
            "Dynamics",
            "Modal analysis",
            "Footbridge case",
            "Potential energy",
        ]);
        expect(withNature(course, "physical").nodes.map((n) => n.name)).toEqual(["Shaking table", "Course room"]);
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

describe("what can be made in a node (stage G4a)", () => {
    const n = (nodeUid: string, kind: GraphNode["kind"], parentUid: string | null, extra: Partial<GraphNode> = {}): GraphNode =>
        ({ nodeUid, kind, name: nodeUid, props: {}, parentUid, position: 0, ...extra }) as GraphNode;
    const g: AssetGraph = {
        groupId: "1",
        nodes: [
            n("course", "folder", null),
            n("root", "asset", "course"),
            n("zone", "folder", "root"),
            n("sub", "asset", "zone", { isSubasset: true }),
            n("subfolder", "folder", "sub"),
            n("dev", "device", "root"),
            n("t", "topic", "dev", { topicType: "dev2pdb" }),
            n("s", "sensor", "t"),
            n("room", "asset", null, { context: "group" }),
        ],
        edges: [],
    };
    const kinds = (uid: string | null) => addOptions(g, uid ? (g.nodes.find((x) => x.nodeUid === uid) ?? null) : null).map((o) => o.kind);
    it("follows the rules of the graph", () => {
        expect(kinds(null)).toEqual(["folder", "asset"]);
        expect(kinds("course")).toEqual(["folder", "asset"]);
        expect(kinds("root")).toEqual(["folder", "subasset", "device", "topic"]);
        expect(kinds("zone")).toEqual(["folder", "subasset"]);
        expect(kinds("sub")).toEqual(["folder", "device", "topic"]);
        expect(kinds("subfolder")).toEqual(["folder"]);
        expect(kinds("dev")).toEqual(["topic"]);
        expect(kinds("t")).toEqual(["sensor"]);
        expect(kinds("s")).toEqual([]);
        expect(kinds("room")).toEqual(["device", "topic"]);
    });
});
