// What an AI agent proposes to change in the data of a FEM model (pipelines' nodes/aiAgentDraft.go): a JSON Patch (RFC 6902, with
// add, replace and remove) made on its draft or, without one, on a version. It is opened as the draft of the model, by the user.
import { type FemModel, readFemModel, readFemModelInfo, saveFemModelDraft } from "./femModelsApi";
import type { ApiAuth } from "../Workspace/viewerLayoutApi";

export interface FemChange {
    op: "add" | "replace" | "remove";
    path: string;
    value?: unknown;
}
export interface FemProposal {
    modelId: string;
    name: string;
    base: number;
    revision: string;
    changes: FemChange[];
}

export const sanitizeFemProposal = (value: any): FemProposal | undefined => {
    if (!value || typeof value !== "object" || typeof value.modelId !== "string" || typeof value.base !== "number" || !Array.isArray(value.changes)) return undefined;
    if (!value.changes.every((c: any) => c && ["add", "replace", "remove"].includes(c.op) && typeof c.path === "string" && c.path.startsWith("/"))) return undefined;
    return { modelId: value.modelId, name: String(value.name ?? ""), base: value.base, revision: typeof value.revision === "string" ? value.revision : "", changes: value.changes };
};

const missing = (path: string): never => {
    throw new Error(`The model has no ${path}: it was changed since. Ask the assistant again.`);
};

// A copy of the data with the changes
export const applyChanges = (data: Record<string, unknown>, changes: FemChange[]): Record<string, unknown> => {
    const out = structuredClone(data);
    for (const { op, path, value } of changes) {
        const parts = path.slice(1).split("/").map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
        const last = parts.pop()!;
        let at: any = out;
        for (const part of parts) {
            if (at === null || typeof at !== "object" || !Object.hasOwn(at, part)) missing(path);
            at = at[part];
        }
        if (at === null || typeof at !== "object") missing(path);
        const isThere = Object.hasOwn(at, last);
        if (Array.isArray(at)) {
            const index = op === "add" && last === "-" ? at.length : Number(last);
            if (!/^(-|0|[1-9]\d*)$/.test(last) || !(index < at.length || (op === "add" && index === at.length))) missing(path);
            at.splice(index, op === "add" ? 0 : 1, ...(op === "remove" ? [] : [structuredClone(value)]));
        } else if (op === "remove") {
            if (!isThere) missing(path);
            delete at[last];
        } else {
            if (op === "replace" && !isThere) missing(path);
            // (never the prototype of the object)
            Object.defineProperty(at, last, { value: structuredClone(value), enumerable: true, configurable: true, writable: true });
        }
    }
    return out;
};

// Makes the proposal the draft of the model; an error when the model is not the one it was made on
export const openFemProposal = async (groupId: Id, proposal: FemProposal, auth: ApiAuth): Promise<FemModel> => {
    const model = await readFemModelInfo(groupId, proposal.modelId, auth);
    const [revision, base] = model.draft ? [model.draft.revision, model.draft.base] : ["", model.version.version];
    if (revision !== proposal.revision || base !== proposal.base) throw new Error("The model was changed since it was proposed: ask the assistant again.");
    const { data } = await readFemModel(groupId, model.id, model.draft ? 0 : base, auth);
    return saveFemModelDraft(groupId, model.id, { data: applyChanges(data, proposal.changes), revision, base, check: true }, auth);
};
