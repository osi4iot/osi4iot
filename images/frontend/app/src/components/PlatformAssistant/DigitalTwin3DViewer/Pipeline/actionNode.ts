// Action nodes: the operations of a pipeline that someone launches by their name (docs/pestanas_pipeline.md §6). These
// checks mirror those of pipelines (nodes/actionLogic.go), so that the editor shows the problems before deploying.
import { AI_TOOL_MAX_NAME, AI_TOOL_MAX_PARAMETERS, isValidToolName, type AiToolParameter } from "./aiTool";
import { storedNodes } from "./pipelineFile";

export type ActionEffect = "costly" | "changes" | "sends";
export type ActionRole = "Viewer" | "Editor" | "Admin";
export type ActionConfirm = "never" | "agent" | "always";

export const ACTION_EFFECTS: { value: ActionEffect; label: string; hint: string }[] = [
    { value: "costly", label: "Costly", hint: "it calculates for long or spends" },
    { value: "changes", label: "Changes data", hint: "it writes a slide, a state, a database" },
    { value: "sends", label: "Sends outside", hint: "e-mail, Telegram, a device" },
];

export interface ActionParameter extends AiToolParameter {
    unit?: string;
    min?: number | string;
    max?: number | string;
    default?: string | number | boolean;
}

export interface ActionSettings {
    actionName?: string;
    description?: string;
    parameters?: ActionParameter[];
    effects?: ActionEffect[];
    estimatedTime?: string;
    minRole?: ActionRole;
    confirm?: ActionConfirm;
    ifRunning?: "skip" | "queue";
}

export const ACTION_DEFAULT_SETTINGS: Required<ActionSettings> = {
    actionName: "",
    description: "",
    parameters: [],
    effects: ["costly"],
    estimatedTime: "",
    minRole: "Editor",
    confirm: "agent",
    ifRunning: "skip",
};

const RESERVED = ["userName", "action", "timestamp"];

// a limit or a default as it is written: "" or not a number is none
export const limitOf = (value: unknown): number | undefined => {
    if (value === undefined || value === null || value === "") return undefined;
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
};

export const actionProblems = (s: ActionSettings): string[] => {
    const problems: string[] = [];
    if (!isValidToolName((s.actionName ?? "").trim())) {
        problems.push(`The name of the action must start with a letter and have only letters, digits and _ (at most ${AI_TOOL_MAX_NAME}).`);
    }
    const parameters = s.parameters ?? [];
    if (parameters.length > AI_TOOL_MAX_PARAMETERS) problems.push(`At most ${AI_TOOL_MAX_PARAMETERS} parameters.`);
    const seen = new Set<string>();
    parameters.forEach((p, i) => {
        const name = (p.name ?? "").trim();
        if (!isValidToolName(name)) problems.push(`Parameter ${i + 1}: invalid name "${name}".`);
        else if (RESERVED.includes(name)) problems.push(`Parameter ${i + 1}: "${name}" is reserved.`);
        else if (seen.has(name)) problems.push(`Parameter ${i + 1}: "${name}" is repeated.`);
        seen.add(name);
        const [min, max] = [limitOf(p.min), limitOf(p.max)];
        if (min !== undefined && max !== undefined && min > max) problems.push(`${name}: its minimum is more than its maximum.`);
        const given = p.default;
        if (given === undefined || given === "") return;
        if (p.type === "number" || p.type === "integer") {
            const value = limitOf(given);
            if (value === undefined || (p.type === "integer" && !Number.isInteger(value))) problems.push(`${name}: its default must be a ${p.type === "integer" ? "whole " : ""}number.`);
            else if ((min !== undefined && value < min) || (max !== undefined && value > max)) problems.push(`${name}: its default is out of its limits.`);
        } else if (p.type === "string") {
            const allowed = (p.enum ?? "").split(",").map((e) => e.trim()).filter(Boolean);
            if (allowed.length > 0 && !allowed.includes(String(given))) problems.push(`${name}: its default must be one of its allowed values.`);
        }
    });
    return problems;
};

// action_<n>, or that name with the next free number
export const freeActionName = (nodes: any[], name = "action_1"): string => {
    const used = new Set(nodes.filter((node) => node.type === "Action").map((node) => `${node.data?.settings?.actionName ?? ""}`.trim()));
    if (!used.has(name)) return name;
    const base = name.replace(/_\d+$/, "").slice(0, AI_TOOL_MAX_NAME - 4);
    let n = 2;
    while (used.has(`${base}_${n}`)) n++;
    return `${base}_${n}`;
};

export interface PipelineAction {
    name: string;
    description: string;
    parameters: ActionParameter[];
}

// The actions of the pipeline of a digital twin, for the editors of the buttons that launch them
export const pipelineActions = (pipelineFileData: string | null | undefined): PipelineAction[] => {
    const found: PipelineAction[] = [];
    for (const node of storedNodes(pipelineFileData)) {
        if (node?.type !== "Action") continue;
        let settings = node.settings;
        try {
            if (typeof settings === "string") settings = JSON.parse(settings);
        } catch {
            continue;
        }
        const name = String(settings?.actionName ?? "").trim();
        if (!isValidToolName(name)) continue;
        found.push({ name, description: String(settings.description ?? ""), parameters: Array.isArray(settings.parameters) ? settings.parameters : [] });
    }
    return found.sort((a, b) => a.name.localeCompare(b.name));
};
