import { describe, expect, it } from "vitest";
import { type EditorPipeline, deploymentOf } from "./editorTabs";
import { toStored, createNodesAndEdges } from "../Utils/customHooks";
import type { StoredTab } from "./pipelineFile";
import { type TabProposal, lineDiff, mergePatch, openProposal, proposedTab, sanitizeTabProposal, tabChanges } from "./tabProposal";

const node = (nodeUid: string, name: string, type: string, settings: object, wires: string[][] = [[]]) => ({
    nodeUid,
    name,
    type,
    x: 30,
    y: 60,
    numOutputs: wires.length,
    debug: "off",
    settings: JSON.stringify(settings),
    wires: wires.map((ends) => ends.map((nodeEndUid) => ({ nodeEndUid }))),
});
const stored: StoredTab[] = [
    {
        tabUid: "t1",
        name: "Motions",
        class: "Operate",
        enabled: true,
        revision: 4,
        nodes: [node("n1", "In", "Delay", { duration: 1 }, [["n2"]]), node("n2", "Send", "Delay", { duration: 2, token: "s3cret" }), node("n3", "Note", "Comment", { comment: "x" }, [])],
    },
];
const proposal: TabProposal = {
    tabUid: "t1",
    revision: 4,
    name: "Motions",
    class: "Operate",
    removed: ["n3"],
    nodes: [
        { nodeUid: "n1", name: "In", type: "Delay", x: 30, y: 60, numOutputs: 1, settings: { duration: 5 }, wires: [[{ nodeEndUid: "n9" }]] },
        { nodeUid: "n9", name: "Limit", type: "Switch", x: 230, y: 130, numOutputs: 1, settings: { property: "payload.value" }, wires: [[{ nodeEndUid: "n2" }]] },
    ],
};
const toEditor = (tab: StoredTab) => createNodesAndEdges([], [], JSON.parse(JSON.stringify(tab.nodes)), null, []);
const editor = (changes = 0): EditorPipeline => ({ tabs: [{ ...stored[0], ...toEditor(stored[0]), changes } as any], active: "t1", deleted: [], moved: false });

describe("what an agent proposes for the pipeline", () => {
    it("keeps the settings that it does not change, secrets included", () => {
        const tab = proposedTab({ ...proposal, nodes: [{ ...proposal.nodes[0], nodeUid: "n2", name: "Send", settings: { duration: 9 } }] }, stored) as StoredTab;
        expect(JSON.parse(tab.nodes[1].settings)).toEqual({ duration: 9, token: "s3cret" });
        expect(mergePatch({ a: { b: 1, c: 2 }, l: [1, 2] }, { a: { b: null }, l: [3] })).toEqual({ a: { c: 2 }, l: [3] });
    });

    it("is opened in the editor as a change that is not deployed", () => {
        const next = openProposal(editor(), proposal, stored, toEditor) as EditorPipeline;
        expect(next.tabs[0]).toMatchObject({ changes: 1, revision: 4 });
        const sent = deploymentOf(next, toStored)!.body.tabs[0];
        expect(sent.nodes.map((n: any) => [n.nodeUid, n.wires.flat().map((w: any) => w.nodeEndUid).join()])).toEqual([
            ["n1", "n9"],
            ["n2", ""],
            ["n9", "n2"],
        ]);
        expect(tabChanges(stored[0], { ...next.tabs[0], nodes: toStored(next.tabs[0]) }).map((c) => `${c.kind} ${c.name}`)).toEqual(["changed In", "new Limit", "removed Note"]);
    });

    it("a tab as it is stored has no changes", () => {
        const tab = editor().tabs[0];
        expect(tabChanges(stored[0], { ...tab, nodes: toStored(tab) })).toEqual([]);
    });

    it("a new tab goes beside the others, with a name that is free", () => {
        const next = openProposal(editor(), { ...proposal, tabUid: "new", revision: 0, removed: [], name: "motions" }, stored, toEditor) as EditorPipeline;
        expect(next.tabs.map((t) => t.name)).toEqual(["Motions", "motions 2"]);
        expect(next.tabs[1]).toMatchObject({ tabUid: "new", changes: 1 });
        expect(next.active).toBe("new");
        expect(openProposal(next, { ...proposal, tabUid: "new", revision: 0 }, stored, toEditor)).toMatch(/already open/);
    });

    it("is not opened over something else", () => {
        expect(openProposal(editor(2), proposal, stored, toEditor)).toMatch(/changes of yours/);
        expect(openProposal(editor(), { ...proposal, revision: 3 }, stored, toEditor)).toMatch(/not proposed on the tab/);
        expect(openProposal(editor(), proposal, [], toEditor)).toMatch(/not in the pipeline/);
    });

    it("says what changes of each node", () => {
        const [changed, added] = tabChanges(stored[0], proposedTab(proposal, stored) as StoredTab);
        expect(changed.fields).toEqual([
            { name: "goes to", before: "0: Send", after: "0: Limit" },
            { name: "duration", before: "1", after: "5" },
        ]);
        expect(added.fields.map((f) => f.name)).toEqual(["goes to", "property"]);
    });

    it("compares lines", () => {
        expect(lineDiff("a\nb\nc", "a\nx\nc").map((l) => l.mark + l.text)).toEqual([" a", "-b", "+x", " c"]);
        expect(lineDiff("1\n2\n3\n4\n5\n6", "1\n2\n3\n4\n5\n7").map((l) => l.mark + l.text)).toEqual([" …", " 4", " 5", "-6", "+7"]);
        expect(lineDiff("", "n").map((l) => l.mark + l.text)).toEqual(["+n"]);
    });

    it("takes only what is well formed", () => {
        expect(sanitizeTabProposal(proposal)).toEqual(proposal);
        expect(sanitizeTabProposal({ ...proposal, nodes: [{ nodeUid: "a" }] })).toBeUndefined();
        expect(sanitizeTabProposal(null)).toBeUndefined();
    });
});
