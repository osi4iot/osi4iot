import { describe, expect, it } from "vitest";
import YAML from "yaml";
import {
    EditorPipeline,
    addTab,
    deployed,
    deploymentOf,
    discardChanges,
    duplicateTab,
    editTab,
    emptyPipeline,
    importTabs,
    isChanged,
    moveTab,
    newTab,
    removeTab,
    tabNameProblem,
    updateTab,
    withStored,
} from "./editorTabs";
import { StoredTab, hasTabs, pipelineFileText, storedNodes, storedTabs, tabsOfFile } from "./pipelineFile";

const node = (nodeUid: string, type = "Function", settings: object = {}) => ({ nodeUid, name: nodeUid, type, x: 0, y: 0, settings: JSON.stringify(settings), wires: [] });
const stored = (tabUid: string, revision: number, nodes = [node(`${tabUid}-n`)], more: Partial<StoredTab> = {}): StoredTab => ({
    tabUid,
    name: tabUid,
    class: "Operate",
    enabled: true,
    revision,
    nodes,
    ...more,
});
const toEditor = (tab: StoredTab) => ({
    nodes: tab.nodes.map((n) => ({ id: n.nodeUid, type: n.type, position: { x: 0, y: 0 }, data: { label: n.name, settings: JSON.parse(n.settings) } })),
    edges: [],
});
const toStored = (tab: { nodes: any[] }) => tab.nodes.map((n) => n.id);
const uids = (p: EditorPipeline) => p.tabs.map((tab) => tab.tabUid).join();
const touch = (p: EditorPipeline, uid: string) => updateTab(p, uid, (tab) => ({ ...tab, changes: tab.changes + 1 }));

describe("tabs of the pipeline in the editor", () => {
    const start = withStored(null, [stored("a", 1), stored("b", 1), stored("c", 1)], toEditor);

    it("starts with one empty Operate tab and no changes", () => {
        const p = withStored(null, [], toEditor);
        expect(p.tabs.map((t) => [t.name, t.class])).toEqual([["Main", "Operate"]]);
        expect(isChanged(p)).toBe(false);
        expect(deploymentOf(p, toStored)).toBeNull();
    });

    it("deploys only what changed, with the revision it was read with", () => {
        const p = touch(start, "b");
        const { body } = deploymentOf(p, toStored)!;
        expect(body.tabs.map((t) => [t.tabUid, t.revision, t.nodes])).toEqual([["b", 1, ["b-n"]]]);
        expect(body.tabOrder).toEqual(["a", "b", "c"]);
        expect(deploymentOf(p, toStored, "a")).toBeNull();
    });

    it("keeps the changes made while a tab was being deployed", () => {
        const p = touch(start, "b");
        const deployment = deploymentOf(p, toStored)!;
        const saved = [stored("a", 1), stored("b", 2), stored("c", 1)];
        const after = deployed(p, deployment, saved);
        expect(isChanged(after)).toBe(false);
        expect(after.tabs[1].revision).toBe(2);
        expect(isChanged(deployed(touch(p, "b"), deployment, saved))).toBe(true);
        // what is stored is what is here: the tabs are the same objects
        expect(withStored(after, saved, toEditor).tabs[1]).toBe(after.tabs[1]);
    });

    it("takes what another user saved, but not over what was changed here", () => {
        const p = withStored(touch(start, "b"), [stored("a", 2, [node("other")]), stored("b", 2, [node("other2")]), stored("c", 1)], toEditor);
        expect(p.tabs[0].nodes[0].id).toBe("other");
        expect(p.tabs[1].nodes[0].id).toBe("b-n");
        expect(p.tabs[1].revision).toBe(1); // (admin_api will refuse it)
        const back = discardChanges(p, "b", [stored("b", 2, [node("other2")])], toEditor);
        expect(back.tabs[1]).toMatchObject({ revision: 2, changes: 0 });
        expect(back.tabs[1].nodes[0].id).toBe("other2");
    });

    it("keeps new, deleted and moved tabs until they are deployed", () => {
        let p = addTab(start, { ...newTab("new", "View"), tabUid: "n" });
        p = moveTab(removeTab(p, "a"), "c", -1);
        expect(uids(p)).toBe("c,b,n");
        expect(uids(withStored(p, [stored("a", 1), stored("b", 1), stored("c", 1)], toEditor))).toBe("c,b,n");
        const { body } = deploymentOf(p, toStored)!;
        expect(body).toMatchObject({ deletedTabs: ["a"], tabOrder: ["c", "b", "n"] });
        const one = deploymentOf(p, toStored, "n")!;
        expect(one.body.deletedTabs).toBeUndefined();
        expect(isChanged(deployed(p, one, [stored("n", 1)]))).toBe(true);
        expect(isChanged(deployed(p, deploymentOf(p, toStored)!, [stored("n", 1)]))).toBe(false);
    });

    it("leaves an empty tab when the last one is deleted", () => {
        const p = removeTab(withStored(null, [stored("a", 1)], toEditor), "a");
        expect(p.tabs).toHaveLength(1);
        expect(p.deleted).toEqual(["a"]);
        expect(p.active).toBe(p.tabs[0].tabUid);
    });

    it("duplicates a tab with uids and links of its own", () => {
        const links = [node("in", "LinkIn", { linkName: "go" }), node("out", "LinkOut", { linkName: "go" }), node("far", "LinkOut", { linkName: "other" })];
        const p = duplicateTab(withStored(null, [stored("a", 1, links), stored("b", 1)], toEditor), "a");
        expect(p.tabs.map((t) => t.name)).toEqual(["a", "a 2", "b"]);
        const copy = p.tabs[1];
        expect(copy.nodes.map((n) => n.data.settings.linkName)).toEqual(["go 2", "go 2", "other"]);
        expect(copy.nodes.some((n) => ["in", "out", "far"].includes(n.id))).toBe(false);
    });

    it("imports the tabs of a file beside those there are, or instead of an empty pipeline", () => {
        const file = [stored("a", 1), stored("z", 1, undefined, { class: "View" })];
        const p = importTabs(start, file, toEditor);
        expect(p.tabs.map((t) => t.name)).toEqual(["a", "b", "c", "a 2", "z"]);
        expect(new Set(p.tabs.flatMap((t) => t.nodes.map((n) => n.id))).size).toBe(5);
        expect(p.active).toBe(p.tabs[3].tabUid);
        expect(importTabs(emptyPipeline(), file, toEditor).tabs.map((t) => t.name)).toEqual(["a", "z"]);
    });

    it("refuses a name that another tab has", () => {
        expect(tabNameProblem(start.tabs, "a", " B ")).toMatch(/another tab/);
        expect(tabNameProblem(start.tabs, "a", "A")).toBeNull();
        expect(tabNameProblem(start.tabs, "a", " ")).not.toBeNull();
        expect(editTab(start, "a", { class: "View" }).tabs[0]).toMatchObject({ class: "View", changes: 1 });
    });
});

describe("the pipeline as text", () => {
    it("reads the list of nodes of before as one Operate tab", () => {
        expect(storedTabs(JSON.stringify([node("n")]))).toMatchObject([{ name: "Main", class: "Operate", enabled: true }]);
        expect(tabsOfFile(YAML.stringify({ nodes: [{ ...node("n"), settings: { a: 1 } }] }))![0].nodes[0].settings).toBe('{"a":1}');
        expect(hasTabs("nodes: []")).toBe(false);
        expect(storedTabs("nonsense")).toEqual([]);
        expect(tabsOfFile("a: 1")).toBeNull();
    });

    it("writes tabs to a file and reads them again", () => {
        const tabs = [stored("a", 3, [node("n", "Function", { code: "x" })], { class: "View", enabled: false })];
        const text = pipelineFileText(tabs);
        expect(YAML.parse(text).tabs[0].nodes[0].settings).toEqual({ code: "x" });
        expect(YAML.parse(text).tabs[0].revision).toBeUndefined();
        const { revision: _revision, ...rest } = tabs[0];
        expect(tabsOfFile(text)).toEqual([rest]);
        expect(hasTabs(text)).toBe(true);
    });

    it("does not count the nodes of a disabled tab among those that run", () => {
        const data = JSON.stringify({ version: 2, tabs: [stored("a", 1), stored("b", 1, undefined, { enabled: false })] });
        expect(storedNodes(data).map((n) => n.nodeUid)).toEqual(["a-n"]);
    });
});
