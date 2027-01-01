// What an AI agent proposes to change in the pipeline (pipelines' nodes/aiAgentDraft.go): a new tab, or the changes to one.
// It only has what changes, and the revision of the tab it was made on. It is opened in the editor as a change that is not
// deployed. Also what changes between two states of a tab, for the card of the chat and for "Changes…" in the menu of a tab.
import { type EditorPipeline, MAX_TABS, type ToEditor, addTab, freeTabName, updateTab } from "./editorTabs";
import type { PipelineTabClass, StoredTab } from "./pipelineFile";

export interface NodeEdit {
    nodeUid: string;
    name: string;
    type: string;
    x: number;
    y: number;
    numOutputs: number;
    // a JSON merge patch (RFC 7386) over the settings of the node, none when it is new
    settings: Record<string, unknown>;
    wires: { nodeEndUid: string }[][];
}

export interface TabProposal {
    tabUid: string;
    revision: number; // 0: a new tab
    name: string;
    class: PipelineTabClass;
    nodes: NodeEdit[];
    removed: string[];
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

export const sanitizeTabProposal = (value: any): TabProposal | undefined => {
    if (!isObject(value) || typeof value.tabUid !== "string" || typeof value.name !== "string" || !Array.isArray(value.nodes)) return undefined;
    const wires = (v: unknown) => Array.isArray(v) && v.every((ends) => Array.isArray(ends) && ends.every((w) => typeof w?.nodeEndUid === "string"));
    const nodes = value.nodes as any[];
    if (!nodes.every((n) => isObject(n) && [n.nodeUid, n.name, n.type].every((t) => typeof t === "string") && isObject(n.settings) && wires(n.wires))) return undefined;
    return {
        tabUid: value.tabUid,
        revision: typeof value.revision === "number" ? value.revision : 0,
        name: value.name,
        class: value.class === "View" ? "View" : "Operate",
        nodes: nodes.map((n) => ({ ...n, x: Number(n.x) || 0, y: Number(n.y) || 0, numOutputs: Number(n.numOutputs) || 0 })),
        removed: Array.isArray(value.removed) ? value.removed.filter((uid: unknown) => typeof uid === "string") : [],
    };
};

export const mergePatch = (target: unknown, patch: unknown): unknown => {
    if (!isObject(patch)) return patch;
    const out: Record<string, unknown> = isObject(target) ? { ...target } : {};
    for (const [key, value] of Object.entries(patch)) {
        if (value === null) delete out[key];
        else out[key] = mergePatch(out[key], value);
    }
    return out;
};

const settingsOf = (node: any): Record<string, unknown> => {
    if (typeof node?.settings !== "string") return isObject(node?.settings) ? node.settings : {};
    try {
        const settings = JSON.parse(node.settings || "{}");
        return isObject(settings) ? settings : {};
    } catch {
        return {};
    }
};

// The tab as the proposal leaves it, or why it cannot be opened over the stored one
export const proposedTab = (proposal: TabProposal, stored: StoredTab[]): StoredTab | string => {
    const was = stored.find((tab) => tab.tabUid === proposal.tabUid);
    if (proposal.revision > 0) {
        if (!was) return "The tab is not in the pipeline any more: ask the assistant again.";
        if (was.revision !== proposal.revision) return "It was not proposed on the tab that you have: ask the assistant again or, if somebody else deployed it, reload the page.";
    } else if (was) return "The tab is already in the pipeline.";
    const edits = new Map(proposal.nodes.map((node) => [node.nodeUid, node]));
    const removed = new Set(proposal.removed);
    const edited = (edit: NodeEdit, node?: any) => ({
        debug: "off",
        ...node,
        ...edit,
        settings: JSON.stringify(mergePatch(settingsOf(node), edit.settings)),
    });
    const nodes = (was?.nodes ?? [])
        .filter((node) => !removed.has(node.nodeUid))
        .map((node) => (edits.has(node.nodeUid) ? edited(edits.get(node.nodeUid)!, node) : node));
    const known = new Set(nodes.map((node) => node.nodeUid));
    nodes.push(...proposal.nodes.filter((edit) => !known.has(edit.nodeUid)).map((edit) => edited(edit)));
    return { tabUid: proposal.tabUid, name: proposal.name, class: proposal.class, enabled: was?.enabled ?? true, revision: was?.revision, nodes };
};

// Opens a proposal in the editor, as a change to deploy, or says why it cannot be
export const openProposal = (p: EditorPipeline, proposal: TabProposal, stored: StoredTab[], toEditor: ToEditor): EditorPipeline | string => {
    const tab = proposedTab(proposal, stored);
    if (typeof tab === "string") return tab;
    const mine = p.tabs.find((t) => t.tabUid === tab.tabUid);
    if (proposal.revision === 0) {
        if (mine) return "The tab is already open in the editor.";
        if (p.tabs.length >= MAX_TABS) return `A pipeline has at most ${MAX_TABS} tabs.`;
        const name = freeTabName(p.tabs, tab.name);
        return addTab(p, { tabUid: tab.tabUid, name, class: tab.class, enabled: true, ...toEditor(tab), changes: 1 });
    }
    if (!mine) return "You deleted this tab in the editor, and have not deployed it: deploy or reload the page first.";
    if (mine.changes > 0) return `The tab "${mine.name}" has changes of yours that are not deployed: deploy or discard them first.`;
    return {
        ...updateTab(p, tab.tabUid, (t) => ({ ...t, name: tab.name, class: tab.class, revision: tab.revision, ...toEditor(tab), changes: 1 })),
        active: tab.tabUid,
    };
};

// ── what changes ─────────────────────────────────────────────

export interface FieldChange {
    name: string;
    before: string; // "": it was not there
    after: string;
}
export interface TabChange {
    kind: "new" | "changed" | "removed" | "tab";
    name: string;
    type: string;
    fields: FieldChange[];
}

const textOf = (value: unknown): string => (value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value, null, 2));
// (the same whatever the order of the keys)
const sorted = (value: unknown): unknown =>
    Array.isArray(value) ? value.map(sorted) : isObject(value) ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])])) : value;
const isSame = (a: unknown, b: unknown): boolean => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

const fieldsOf = (before: Record<string, unknown>, after: Record<string, unknown>): FieldChange[] =>
    Array.from(new Set([...Object.keys(before), ...Object.keys(after)]))
        .filter((key) => !isSame(before[key], after[key]))
        .map((key) => ({ name: key, before: textOf(before[key]), after: textOf(after[key]) }));

// What changes from a tab (null: there was none) to another. Places in the canvas are not a change.
export const tabChanges = (before: Pick<StoredTab, "name" | "class" | "enabled" | "nodes"> | null, after: Pick<StoredTab, "name" | "class" | "enabled" | "nodes">): TabChange[] => {
    const names = new Map<string, string>([...(before?.nodes ?? []), ...after.nodes].map((node) => [node.nodeUid, node.name]));
    const wiresOf = (node: any): string => {
        const outputs = ((node?.wires ?? []) as any[][]).map((ends, i) => (ends?.length ? `${i}: ${ends.map((w) => names.get(w.nodeEndUid) ?? w.nodeEndUid).sort().join(", ")}` : ""));
        return outputs.filter(Boolean).join("\n");
    };
    const all = (node: any) => ({ name: node.name, "goes to": wiresOf(node) || undefined });
    const was = new Map((before?.nodes ?? []).map((node) => [node.nodeUid, node]));
    const left = new Set(after.nodes.map((node) => node.nodeUid));
    const changes: TabChange[] = [];
    if (before) {
        const fields = fieldsOf({ name: before.name, class: before.class, enabled: before.enabled }, { name: after.name, class: after.class, enabled: after.enabled });
        if (fields.length > 0) changes.push({ kind: "tab", name: after.name, type: "", fields });
    }
    for (const node of after.nodes) {
        const old = was.get(node.nodeUid);
        if (!old) changes.push({ kind: "new", name: node.name, type: node.type, fields: fieldsOf({}, { "goes to": wiresOf(node) || undefined, ...settingsOf(node) }) });
        else {
            const fields = [...fieldsOf(all(old), all(node)), ...fieldsOf(settingsOf(old), settingsOf(node))];
            if (fields.length > 0) changes.push({ kind: "changed", name: node.name, type: node.type, fields });
        }
    }
    for (const node of before?.nodes ?? []) {
        if (!left.has(node.nodeUid)) changes.push({ kind: "removed", name: node.name, type: node.type, fields: [] });
    }
    return changes;
};

export interface DiffLine {
    mark: " " | "+" | "-";
    text: string;
}

// The lines that change between two texts, with two lines around them ("…": some are left out)
export const lineDiff = (before: string, after: string): DiffLine[] => {
    const a = before === "" ? [] : before.split("\n");
    const b = after === "" ? [] : after.split("\n");
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start++;
    let end = 0;
    while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
    const [x, y] = [a.slice(start, a.length - end), b.slice(start, b.length - end)];
    const lines: DiffLine[] = a.slice(0, start).map((text) => ({ mark: " ", text }));
    if (x.length * y.length > 1_000_000) {
        lines.push(...x.map((text): DiffLine => ({ mark: "-", text })), ...y.map((text): DiffLine => ({ mark: "+", text })));
    } else {
        // the longest common part
        const common = Array.from({ length: x.length + 1 }, () => new Uint32Array(y.length + 1));
        for (let i = x.length - 1; i >= 0; i--) {
            for (let j = y.length - 1; j >= 0; j--) common[i][j] = x[i] === y[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
        }
        let [i, j] = [0, 0];
        while (i < x.length || j < y.length) {
            if (i < x.length && j < y.length && x[i] === y[j]) {
                lines.push({ mark: " ", text: x[i] });
                i++;
                j++;
            } else if (i < x.length && (j >= y.length || common[i + 1][j] >= common[i][j + 1])) lines.push({ mark: "-", text: x[i++] });
            else lines.push({ mark: "+", text: y[j++] });
        }
    }
    lines.push(...a.slice(a.length - end).map((text): DiffLine => ({ mark: " ", text })));
    const near = lines.map((_, k) => lines.slice(Math.max(0, k - 2), k + 3).some((line) => line.mark !== " "));
    return lines.flatMap((line, k): DiffLine[] => (near[k] ? [line] : k === 0 || near[k - 1] ? [{ mark: " ", text: "…" }] : []));
};
