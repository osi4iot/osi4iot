// The tabs of the pipeline in the editor: each with its nodes and edges (those of React Flow) and how many changes it has
// that are not deployed. Pure functions; the state is in usePipelineTabs.ts.
import { freeActionName } from "./actionNode";
import { newUid } from "../../../../tools/newUid";
import { MAIN_TAB_NAME, PipelineTabClass, StoredTab } from "./pipelineFile";
import { edgeOutputIndex, prepareNodesForInsertion } from "./pipelineClipboard";
import { editorNodeProblem } from "./pipelineNodeClasses";

export const MAX_TABS = 30; // (as admin_api: pipelineTabs.ts)
export const MAX_TAB_NAME = 60;

export interface EditorTab {
    tabUid: string;
    name: string;
    class: PipelineTabClass;
    enabled: boolean;
    // the one it was read with; none: it was never deployed
    revision?: number;
    // it only reaches the asset of its digital twin, by the role of who saved it
    limited?: boolean;
    nodes: any[];
    edges: any[];
    // changes made since it was read or deployed (0: as it is stored)
    changes: number;
}

export interface EditorPipeline {
    tabs: EditorTab[];
    active: string;
    // the uids of the stored tabs that were deleted here, not deployed yet
    deleted: string[];
    // the tabs were put in another order
    moved: boolean;
}

export type ToEditor = (tab: StoredTab) => { nodes: any[]; edges: any[] };

export const newTab = (name: string, tabClass: PipelineTabClass): EditorTab => ({
    tabUid: newUid(),
    name,
    class: tabClass,
    enabled: true,
    nodes: [],
    edges: [],
    changes: 0,
});

export const emptyPipeline = (): EditorPipeline => {
    const tab = newTab(MAIN_TAB_NAME, "Operate");
    return { tabs: [tab], active: tab.tabUid, deleted: [], moved: false };
};

export const isChanged = (p: EditorPipeline): boolean => p.moved || p.deleted.length > 0 || p.tabs.some((tab) => tab.changes > 0);

export const activeTabOf = (p: EditorPipeline): EditorTab => p.tabs.find((tab) => tab.tabUid === p.active) ?? p.tabs[0];

export const allNodesOf = (p: EditorPipeline): any[] => p.tabs.flatMap((tab) => tab.nodes);

export const freeTabName = (tabs: { name: string }[], name: string): string => {
    const used = new Set(tabs.map((tab) => tab.name.trim().toLowerCase()));
    const base = name.trim().slice(0, MAX_TAB_NAME - 4) || "Tab";
    if (!used.has(base.toLowerCase())) return base;
    let n = 2;
    while (used.has(`${base} ${n}`.toLowerCase())) n++;
    return `${base} ${n}`;
};

export const tabNameProblem = (tabs: EditorTab[], tabUid: string, name: string): string | null => {
    const text = name.trim();
    if (text === "" || text.length > MAX_TAB_NAME) return `The name of a tab has from 1 to ${MAX_TAB_NAME} characters`;
    if (tabs.some((tab) => tab.tabUid !== tabUid && tab.name.trim().toLowerCase() === text.toLowerCase())) {
        return `There is another tab named "${text}"`;
    }
    return null;
};

// The pipeline that is stored now, keeping what was changed here and is not deployed. rebuild: the nodes are made again even
// if the tab is the same (they hold the NATS connection).
export const withStored = (p: EditorPipeline | null, stored: StoredTab[], toEditor: ToEditor, rebuild = false): EditorPipeline => {
    if (stored.length === 0 && !p) return emptyPipeline();
    const local = new Map((p?.tabs ?? []).map((tab) => [tab.tabUid, tab]));
    const deleted = (p?.deleted ?? []).filter((uid) => stored.some((tab) => tab.tabUid === uid));
    const storedUids = new Set(stored.map((tab) => tab.tabUid));
    const tabs: EditorTab[] = [];
    for (const tab of stored) {
        if (deleted.includes(tab.tabUid)) continue;
        const mine = local.get(tab.tabUid);
        if (mine && (mine.changes > 0 || (!rebuild && tab.revision !== undefined && mine.revision === tab.revision))) {
            tabs.push(mine);
        } else {
            const { nodes: _nodes, ...rest } = tab;
            tabs.push({ ...rest, ...toEditor(tab), changes: 0 });
        }
    }
    // those only here: new ones, empty ones, or deleted by somebody else while they were being changed
    for (const tab of p?.tabs ?? []) {
        if (storedUids.has(tab.tabUid)) continue;
        if (tab.changes > 0) tabs.push({ ...tab, revision: undefined });
        else if (stored.length === 0) tabs.push({ ...tab, revision: undefined, nodes: [], edges: [] });
    }
    const moved = !!p?.moved;
    if (moved) {
        const place = new Map(p!.tabs.map((tab, i) => [tab.tabUid, i]));
        tabs.sort((a, b) => (place.get(a.tabUid) ?? tabs.length) - (place.get(b.tabUid) ?? tabs.length));
    }
    if (tabs.length === 0) return { ...emptyPipeline(), deleted };
    const active = tabs.some((tab) => tab.tabUid === p?.active) ? p!.active : tabs[0].tabUid;
    return { tabs, active, deleted, moved };
};

export const updateTab = (p: EditorPipeline, tabUid: string, change: (tab: EditorTab) => EditorTab): EditorPipeline => ({
    ...p,
    tabs: p.tabs.map((tab) => (tab.tabUid === tabUid ? change(tab) : tab)),
});

// a change of the tab itself (its name, class…), to deploy
export const editTab = (p: EditorPipeline, tabUid: string, patch: Partial<Pick<EditorTab, "name" | "class" | "enabled">>): EditorPipeline =>
    updateTab(p, tabUid, (tab) => ({ ...tab, ...patch, changes: tab.changes + 1 }));

export const addTab = (p: EditorPipeline, tab: EditorTab, after?: string): EditorPipeline => {
    const at = after ? p.tabs.findIndex((t) => t.tabUid === after) + 1 : p.tabs.length;
    const tabs = [...p.tabs];
    tabs.splice(at || p.tabs.length, 0, { ...tab, changes: 1 });
    return { ...p, tabs, active: tab.tabUid, moved: p.moved || at < p.tabs.length };
};

export const removeTab = (p: EditorPipeline, tabUid: string): EditorPipeline => {
    const index = p.tabs.findIndex((tab) => tab.tabUid === tabUid);
    if (index < 0) return p;
    let tabs = p.tabs.filter((tab) => tab.tabUid !== tabUid);
    const deleted = p.tabs[index].revision !== undefined ? [...p.deleted, tabUid] : p.deleted;
    if (tabs.length === 0) tabs = emptyPipeline().tabs;
    const active = p.active === tabUid ? tabs[Math.min(index, tabs.length - 1)].tabUid : p.active;
    return { ...p, tabs, deleted, active };
};

export const moveTab = (p: EditorPipeline, tabUid: string, steps: number): EditorPipeline => {
    const from = p.tabs.findIndex((tab) => tab.tabUid === tabUid);
    const to = from + steps;
    if (from < 0 || to < 0 || to >= p.tabs.length) return p;
    const tabs = [...p.tabs];
    tabs.splice(to, 0, ...tabs.splice(from, 1));
    return { ...p, tabs, moved: true };
};

const linkNameOf = (node: any): string => `${node.data?.settings?.linkName ?? ""}`.trim();

export const freeLinkName = (nodes: any[], name = "link 1"): string => {
    const used = new Set(nodes.filter((node) => node.type === "LinkIn").map(linkNameOf));
    if (!used.has(name)) return name;
    const base = name.replace(/ \d+$/, "");
    let n = 2;
    while (used.has(`${base} ${n}`)) n++;
    return `${base} ${n}`;
};

// A copy of a tab, with uids and names of its own. A Link in and an Action get another name, and the Link out of the copy follow it.
export const duplicateTab = (p: EditorPipeline, tabUid: string): EditorPipeline => {
    const tab = p.tabs.find((t) => t.tabUid === tabUid);
    if (!tab) return p;
    const all = allNodesOf(p);
    const copy = prepareNodesForInsertion(tab.nodes, tab.edges, all, { regenerateIds: true });
    if (copy.error !== undefined) return p;
    const links = new Map<string, string>();
    const taken = [...all];
    for (const node of copy.nodes) {
        if (node.type === "Action") {
            // (two actions cannot have the same name)
            node.data.settings.actionName = freeActionName(taken, node.data.settings.actionName);
            taken.push(node);
        }
        if (node.type !== "LinkIn") continue;
        const was = linkNameOf(node);
        const name = freeLinkName(taken, was);
        links.set(was, name);
        node.data.settings.linkName = name;
        taken.push(node);
    }
    for (const node of copy.nodes) {
        if (node.type === "LinkOut" && links.has(linkNameOf(node))) node.data.settings.linkName = links.get(linkNameOf(node));
    }
    return addTab(p, { ...newTab(freeTabName(p.tabs, tab.name), tab.class), enabled: tab.enabled, nodes: copy.nodes, edges: copy.edges }, tabUid);
};

// ── the class of a tab ───────────────────────────────────────

export interface ViewProblem {
    node: any;
    why: string;
}

// What keeps a tab from being of class View: the nodes that it may not have, and the links to Operate tabs
export const viewProblems = (p: EditorPipeline, tabUid: string): ViewProblem[] => {
    const tab = p.tabs.find((t) => t.tabUid === tabUid);
    const operate = new Set(
        p.tabs.filter((t) => t.tabUid !== tabUid && t.class === "Operate").flatMap((t) => t.nodes.filter((n) => n.type === "LinkIn").map(linkNameOf)),
    );
    return (tab?.nodes ?? []).flatMap((node) => {
        const why =
            node.type === "LinkOut" && operate.has(linkNameOf(node))
                ? "it leads to an Operate tab, and a View tab cannot start what changes the state"
                : editorNodeProblem(node);
        return why === null ? [] : [{ node, why }];
    });
};

// Those nodes and all that lead to them: once they are moved, what is left only receives from them
export const withSources = (tab: EditorTab, nodeIds: string[]): Set<string> => {
    const ids = new Set(nodeIds);
    for (const id of ids) {
        for (const edge of tab.edges) if (edge.target === id) ids.add(edge.source); // (a Set goes on with what is added)
    }
    return ids;
};

const linkNode = (type: "LinkIn" | "LinkOut", linkName: string, position: { x: number; y: number }) => {
    const id = newUid();
    const label = `${type === "LinkIn" ? "From" : "To"} ${linkName}`;
    return { id, type, position, data: { label, nodeUid: id, numOutputs: type === "LinkIn" ? 1 : 0, settings: { linkName } } };
};
const wire = (source: string, output: number, target: string) => ({ id: `${source}-${output}-${target}`, source, target, sourceHandle: `${source}-${output}` });

// Makes a tab of class View: the nodes that do not fit, with those that lead to them, go to an Operate tab (a new one, or
// that of toUid), and a pair of Link nodes takes the place of each output that goes on in the View tab
export const changeToView = (p: EditorPipeline, tabUid: string, toUid?: string): EditorPipeline => {
    const tab = p.tabs.find((t) => t.tabUid === tabUid);
    if (!tab) return p;
    const problems = viewProblems(p, tabUid);
    if (problems.length === 0) return editTab(p, tabUid, { class: "View" });
    const ids = withSources(tab, problems.map(({ node }) => node.id));
    const moved = tab.nodes.filter((node) => ids.has(node.id));
    const movedEdges = tab.edges.filter((edge) => ids.has(edge.source) && ids.has(edge.target));
    let nodes = tab.nodes.filter((node) => !ids.has(node.id));
    let edges = tab.edges.filter((edge) => !ids.has(edge.source) && !ids.has(edge.target));
    const taken = [...allNodesOf(p)];
    const links = new Map<string, any>();
    for (const edge of tab.edges) {
        if (!ids.has(edge.source) || ids.has(edge.target)) continue;
        const output = edgeOutputIndex(edge);
        const key = `${edge.source}-${output}`;
        let linkIn = links.get(key);
        if (!linkIn) {
            const source = tab.nodes.find((node) => node.id === edge.source);
            const { x, y } = source.position;
            const linkName = freeLinkName(taken, `${source.data?.label ?? source.type}`.slice(0, 50));
            const linkOut = linkNode("LinkOut", linkName, { x: x + 220, y: y + 60 * output });
            linkIn = linkNode("LinkIn", linkName, { x, y: y + 60 * output });
            links.set(key, linkIn);
            taken.push(linkIn);
            moved.push(linkOut);
            movedEdges.push(wire(edge.source, output, linkOut.id));
            nodes = [...nodes, linkIn];
        }
        edges = [...edges, wire(linkIn.id, 0, edge.target)];
    }
    let next = editTab(p, tabUid, { class: "View" });
    next = updateTab(next, tabUid, (t) => ({ ...t, nodes, edges }));
    const to = p.tabs.find((t) => t.tabUid === toUid && t.class === "Operate" && t.tabUid !== tabUid);
    if (!to) {
        next = addTab(next, { ...newTab(freeTabName(p.tabs, `${tab.name.slice(0, MAX_TAB_NAME - 14)} (operate)`), "Operate"), enabled: tab.enabled, nodes: moved, edges: movedEdges }, tabUid);
        return { ...next, active: tabUid };
    }
    // below what the other tab has
    const bottom = Math.max(...to.nodes.map((node) => node.position.y), -60);
    const top = Math.min(...moved.map((node) => node.position.y));
    const placed = moved.map((node) => ({ ...node, selected: false, position: { ...node.position, y: node.position.y - top + bottom + 120 } }));
    return updateTab(next, to.tabUid, (t) => ({ ...t, nodes: [...t.nodes, ...placed], edges: [...t.edges, ...movedEdges], changes: t.changes + 1 }));
};

// The tabs of a file beside those there are: their uids and names are changed where they are taken. An empty pipeline is
// replaced.
export const importTabs = (p: EditorPipeline, tabs: StoredTab[], toEditor: ToEditor): EditorPipeline => {
    const isEmpty = p.tabs.every((tab) => tab.nodes.length === 0);
    let next = p;
    if (isEmpty) next = { ...p, tabs: [], deleted: [...p.deleted, ...p.tabs.filter((tab) => tab.revision !== undefined).map((tab) => tab.tabUid)] };
    const first = tabs[0]?.tabUid;
    let active = "";
    for (const tab of tabs) {
        const taken = new Set(allNodesOf(next).map((node) => node.id));
        const made = toEditor(tab);
        const clash = made.nodes.some((node) => taken.has(node.id));
        const own = clash ? prepareNodesForInsertion(made.nodes, made.edges, [], { regenerateIds: true }) : made;
        if ("error" in own && own.error !== undefined) continue;
        const known = next.tabs.some((t) => t.tabUid === tab.tabUid) || next.deleted.includes(tab.tabUid) || tab.tabUid === "main";
        const added: EditorTab = {
            ...newTab(freeTabName(next.tabs, tab.name), tab.class),
            ...(known ? {} : { tabUid: tab.tabUid }),
            enabled: tab.enabled,
            nodes: own.nodes!,
            edges: own.edges!,
        };
        next = addTab(next, added);
        if (tab.tabUid === first) active = added.tabUid;
    }
    return next.tabs.length > 0 ? { ...next, active: active || next.tabs[0].tabUid } : p;
};

// ── the deployment ───────────────────────────────────────────

export interface Deployment {
    body: { tabs: any[]; deletedTabs?: string[]; tabOrder?: string[] };
    // what was sent of each tab (its number of changes), to know if it changed meanwhile
    sent: Map<string, number>;
}

// The stored tabs that deploying would limit to the asset of the digital twin, when who deploys has a role by folders
export const tabsToLimit = (p: EditorPipeline, only?: string): EditorTab[] =>
    p.tabs.filter((tab) => tab.changes > 0 && tab.revision !== undefined && !tab.limited && (!only || tab.tabUid === only));

// What is sent to deploy the changes of the pipeline, or of one tab; null: there are none (the nodes only start again)
export const deploymentOf = (p: EditorPipeline, toStored: (tab: EditorTab) => any[], only?: string): Deployment | null => {
    const tabs = p.tabs.filter((tab) => tab.changes > 0 && (!only || tab.tabUid === only));
    if (tabs.length === 0 && (only || (p.deleted.length === 0 && !p.moved))) return null;
    return {
        body: {
            tabs: tabs.map((tab) => ({
                tabUid: tab.tabUid,
                name: tab.name,
                class: tab.class,
                enabled: tab.enabled,
                ...(tab.revision !== undefined ? { revision: tab.revision } : {}),
                nodes: toStored(tab),
            })),
            ...(only ? {} : { deletedTabs: p.deleted, tabOrder: p.tabs.map((tab) => tab.tabUid) }),
        },
        sent: new Map(tabs.map((tab) => [tab.tabUid, tab.changes])),
    };
};

// Once deployed: the revisions that admin_api gave. A tab changed while it was being sent goes on having changes.
export const deployed = (p: EditorPipeline, { body, sent }: Deployment, saved: { tabUid: string; revision?: number; limited?: boolean }[]): EditorPipeline => {
    const now = new Map(saved.map((tab) => [tab.tabUid, tab]));
    return {
        ...p,
        tabs: p.tabs.map((tab) =>
            sent.has(tab.tabUid)
                ? { ...tab, revision: now.get(tab.tabUid)?.revision, limited: now.get(tab.tabUid)?.limited, changes: tab.changes - sent.get(tab.tabUid)! }
                : tab,
        ),
        deleted: p.deleted.filter((uid) => !body.deletedTabs?.includes(uid)),
        moved: body.tabOrder ? p.tabs.map((tab) => tab.tabUid).join() !== body.tabOrder.join() : p.moved,
    };
};

// Leaves a tab as it is stored (null: it was never deployed, so it goes away)
export const discardChanges = (p: EditorPipeline, tabUid: string, stored: StoredTab[], toEditor: ToEditor): EditorPipeline => {
    const was = stored.find((tab) => tab.tabUid === tabUid);
    if (!was) return removeTab(updateTab(p, tabUid, (tab) => ({ ...tab, revision: undefined })), tabUid);
    const { nodes: _nodes, ...rest } = was;
    return updateTab(p, tabUid, () => ({ ...rest, ...toEditor(was), changes: 0 }));
};
