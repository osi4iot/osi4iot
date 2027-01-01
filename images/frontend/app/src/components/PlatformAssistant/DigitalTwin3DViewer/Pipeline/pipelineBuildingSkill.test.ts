// The platform skill pipeline-building (admin_api, skill/builtinPipelineSkill.ts) tells the AI agent how to propose tabs of a
// pipeline. Its reference of the nodes and of the library of the Functions, skill/pipelineReference.json, is made here from the
// help of the editor, so that it is written once. After changing a node, its help or osi4iot.d.ts:
//     UPDATE_PIPELINE_REFERENCE=1 pnpm vitest run src/components/PlatformAssistant/DigitalTwin3DViewer/Pipeline/pipelineBuildingSkill.test.ts
import { expect, it } from "vitest";
import { NODE_HELP, type NodeHelpEntry } from "./nodeHelp";
import { NODE_DEFAULTS, NODE_TYPES } from "./NodePalette";
import { VIEW_NODES } from "./pipelineNodeClasses";

const node = globalThis as any; // (the types of the app are those of the browser)
const { readFileSync, writeFileSync } = node.process.getBuiltinModule("node:fs");
const FILE = "../../admin_api/src/components/skill/pipelineReference.json";
const LIBRARY = "src/components/PlatformAssistant/DigitalTwin3DViewer/Pipeline/editor/worker/osi4iot.d.ts";

// (the scripts of a Function are kept with other names than those the palette gives)
const settingsOf = (type: string, settings: Record<string, unknown>) =>
    type === "Function" ? { onMessageScript: settings.onMessage, onInitializationScript: "", onStartScript: "" } : settings;

const nodePage = ({ type, label, numOutputs, settings }: (typeof NODE_DEFAULTS)[number]): string => {
    const help: NodeHelpEntry = type === "Comment" ? { description: "A note in the canvas. It does nothing.", details: "" } : NODE_HELP[type];
    const rule = VIEW_NODES[type];
    const classes = !rule ? "only in Operate tabs." : rule.why ? `in Operate tabs; in View tabs, unless ${rule.why}.` : "in View and Operate tabs.";
    const examples = [...(help.inputExamples ?? []).map((e) => ["Input", e] as const), ...(help.outputExamples ?? []).map((e) => ["Output", e] as const)];
    return [
        `# ${type} (in the editor, "${label}")`,
        help.description,
        `Allowed ${classes} Outputs: ${numOutputs}, if its settings do not change them.`,
        "## Its settings when it is new, which are the names to write in `settings`",
        "```json\n" + JSON.stringify(settingsOf(type, settings), null, 1) + "\n```",
        help.details,
        help.params?.length ? "## What the editor calls them\n" + help.params.map((p) => `- ${p.name}: ${p.description}`).join("\n") : "",
        help.notes?.length ? "## Notes\n" + help.notes.map((n) => `- ${n}`).join("\n") : "",
        ...examples.slice(0, 4).map(([what, e]) => `${what}, ${e.label}:\n\`\`\`json\n${e.code}\n\`\`\``),
    ]
        .filter(Boolean)
        .join("\n\n");
};

// (a skill has at most 50 files)
const SHARED: Record<string, string> = {
    LinkIn: "Link",
    LinkOut: "Link",
    TelegramListen: "Telegram",
    TelegramSend: "Telegram",
    Transcriptor: "Voice",
    Translator: "Voice",
    Text2Speech: "Voice",
};
const nodePages = (): Record<string, string> => {
    const pages: Record<string, string> = {};
    for (const node of NODE_DEFAULTS) {
        const file = `nodes/${SHARED[node.type] ?? node.type}.md`;
        pages[file] = (pages[file] ? pages[file] + "\n" : "") + nodePage(node) + "\n";
    }
    return pages;
};

// the declarations of the library, each group in its page
const GROUPS: [string, RegExp][] = [
    ["fem", /^Fem/],
    ["geo", /^Geo/],
    ["dsp", /^(DSP|Dsp|Extrapolation)/],
    ["image", /^(Image|Mutable|Color|Yolo)/],
    ["core", /./],
];
const libraryPages = (): Record<string, string> => {
    const pages: Record<string, string[]> = {};
    let block: string[] = [];
    let group: string | null = null;
    for (const line of readFileSync(LIBRARY, "utf8").split("\n")) {
        block.push(line);
        const name = /^(?:declare )?(?:interface|class|type|function|const|namespace|var|let) (\w+)/.exec(line)?.[1];
        if (name) group = GROUPS.find(([, pattern]) => pattern.test(name))![0];
        const ends = group && (/^}/.test(line) || (name && !line.trimEnd().endsWith("{")));
        if (!ends) continue;
        (pages[group!] ??= []).push(block.join("\n").trim());
        block = [];
        group = null;
    }
    expect(block.join("").trim()).toBe("");
    return Object.fromEntries(Object.entries(pages).map(([g, blocks]) => [`functions/${g}.md`, `# Library of the Function nodes: ${g}\n\n\`\`\`ts\n${blocks.join("\n\n")}\n\`\`\`\n`]));
};

it("the reference of the skill pipeline-building is that of the editor", () => {
    expect(NODE_TYPES.filter((type) => !NODE_HELP[type])).toEqual(["Comment"]);
    const pages = { ...nodePages(), ...libraryPages() };
    const text = JSON.stringify(pages, null, "\t") + "\n";
    if (node.process.env.UPDATE_PIPELINE_REFERENCE) writeFileSync(FILE, text);
    expect(JSON.parse(readFileSync(FILE, "utf8"))).toEqual(JSON.parse(text));
});
