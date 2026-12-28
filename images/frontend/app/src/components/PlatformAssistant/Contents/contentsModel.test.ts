import { describe, expect, it } from "vitest";
import { AssetGraph, GraphNode } from "../GroupAdminOptions/assetGraphModel";
import { buildContents, contentsRows } from "./contentsModel";

const node = (nodeUid: string, kind: GraphNode["kind"], name: string, parentUid: string | null, over: Partial<GraphNode> = {}): GraphNode => ({
    nodeUid,
    kind,
    name,
    props: {},
    parentUid,
    position: 0,
    ...over,
});

// a course in folders of the group, a topic outside them, a physical machine and a control room
const graph: AssetGraph = {
    groupId: "4",
    nodes: [
        node("nd_course", "folder", "Structures II", null),
        node("nd_dyn", "folder", "Dynamics", "nd_course"),
        node("nd_empty", "folder", "Statics", "nd_course", { position: 1 }),
        node("nd_modal", "asset", "Modal analysis", "nd_dyn", { nature: "conceptual", assetId: "11", digitalTwinIds: ["5"] }),
        node("nd_cases", "folder", "Cases", "nd_modal"),
        node("nd_bridge", "asset", "Footbridge", "nd_cases", { nature: "conceptual", assetId: "12", isSubasset: true }),
        node("nd_energy", "asset", "Potential energy", null, { nature: "conceptual", assetId: "13", position: 1 }),
        node("nd_table", "asset", "Shaking table", null, { assetId: "14", position: 2 }),
        node("nd_room", "asset", "Course room", "nd_course", { assetId: "15", context: "group", position: 2 }),
    ],
    edges: [],
};

describe("the Contents view", () => {
    const tree = buildContents(
        [
            { id: "4", name: "Civil engineering" },
            { id: "5", name: "Plant" },
            { id: "6", name: "Physics" },
        ],
        new Map([["4", graph]]),
        [
            { id: "30", groupId: "5", description: "Pump", assetUid: "a30" },
            { id: "31", groupId: "6", description: "Optics", assetUid: "a31", nature: "conceptual" },
            { id: "32", groupId: "6", description: "Lens case", assetUid: "a32", nature: "conceptual", parentAssetId: "31" },
        ],
    );

    it("keeps the groups, folders and conceptual assets, and leaves the rest out", () => {
        expect(tree.map((g) => g.name)).toEqual(["Civil engineering", "Physics"]);
        const rows = contentsRows(tree, new Set(["group-4", "nd_course", "nd_dyn", "nd_modal", "nd_cases"]), "");
        expect(rows.map((r) => `${r.depth}:${r.node.name}`)).toEqual([
            "0:Civil engineering",
            "1:Structures II",
            "2:Dynamics",
            "3:Modal analysis",
            "4:Cases",
            "5:Footbridge",
            "1:Potential energy",
            "0:Physics",
        ]);
        expect(rows[5].node.isSubasset).toBe(true);
        expect(rows[3].node.assetId).toBe("11");
    });

    it("closes what is not expanded and opens what matches a search", () => {
        expect(contentsRows(tree, new Set(), "").map((r) => r.node.name)).toEqual(["Civil engineering", "Physics"]);
        expect(contentsRows(tree, new Set(), "foot").map((r) => r.node.name)).toEqual([
            "Civil engineering",
            "Structures II",
            "Dynamics",
            "Modal analysis",
            "Cases",
            "Footbridge",
        ]);
        // without its graph, a group shows its conceptual root assets
        expect(contentsRows(tree, new Set(), "optics").map((r) => r.node.name)).toEqual(["Physics", "Optics"]);
    });
});
