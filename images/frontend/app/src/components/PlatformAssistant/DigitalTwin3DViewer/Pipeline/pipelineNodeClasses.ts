// What a View tab of a pipeline may have (docs/pestanas_pipeline.md §4): it shows, and neither changes the state of the
// digital twin nor calculates. It is a list of what is allowed: a type of node that is not here is only for Operate tabs.
//
// The same table is in pipelines (common/node_classes.go) and admin_api (pipelineNodeClasses.ts); pipelineNodeClasses.test.ts
// compares this one with docs/pipeline_node_classes.json.

// When a type of node may be in a View tab ({}: always)
export interface INodeViewRule {
    // its settings must be as one of these: each setting with one of its values ("": it is not there)
    only?: Record<string, string[]>[];
    // and none of these settings may have one of these values
    not?: Record<string, string[]>;
    // what is wrong when it may not
    why?: string;
}

export const VIEW_NODES: Record<string, INodeViewRule> = {
    Listen: {},
    Inject: {},
    Trigger: {},
    Delay: {},
    Splitter: {},
    Batch: {},
    Switch: {},
    Join: {},
    Window: {},
    Deadband: {},
    Comment: {},
    Function: {},
    Raster: {},
    SensorField: {},
    FemResults: {},
    LinkIn: {},
    LinkOut: {},
    AiTool: {},
    MlModel: { not: { executionProvider: ["cuda", "tensorrt"] }, why: "it asks for the GPU" },
    PoseEstimation: { not: { executionProvider: ["cuda", "tensorrt"] }, why: "it asks for the GPU" },
    Weather: { only: [{ source: ["", "open-meteo", "ecmwf-opendata", "glofas"] }], why: "its source needs a key, whose quota is that of the account" },
    Publish: { only: [{ publishTo: ["Reply"] }, { publishTo: ["Topic reference"], topic: ["dtm2sim"] }], why: "it publishes to something else than dtm2sim, or the Reply of an AI Tool" },
    IoTDb: { only: [{ queryMode: ["static_query"], action: ["Read"] }], why: "its action is not Read" },
    S3Storage: { only: [{ queryMode: ["static_query"], action: ["Read"] }], why: "its action is not Read" },
    AssetState: { only: [{ action: ["Get state of current asset", "Get states of assets in current group"] }], why: "its action is not one of Get" },
};

// The functions of the library that the scripts of a View tab may call; "*": all those of its package
export const VIEW_FUNCTIONS: Record<string, string[]> = {
    log: ["*"],
    utils: ["*"],
    time: ["*"],
    image: ["*"],
    color: ["*"],
    dsp: ["*"],
    yolo: ["*"],
    tabStore: ["*"],
    kvStore: ["GetNumberValue", "GetStringValue", "GetBooleanValue", "GetArrayValue", "GetObjectValue", "ExistsKey", "ListKeys"],
    http: ["Get"],
    geo: ["Grid", "Around", "Cells", "Sample", "Interpolate", "Contours", "ToUTM", "FromUTM", "ReadFromSlide", "CfdPressureLoads", "WindPressure"],
    fem: ["Points", "ReducedCoefficients", "ViewerCoordinates", "SdofDuhamel", "SdofNewmark", "Amplification", "Validate", "Estimate",
        "Beam", "Frame", "Truss", "Rect", "Brick", "Box"],
};

export const viewFunctionAllowed = (pkg: string, fn: string): boolean => {
    const allowed = VIEW_FUNCTIONS[pkg] ?? [];
    return allowed.includes("*") || allowed.includes(fn);
};

const settingIn = (settings: Record<string, unknown>, name: string, values: string[]): boolean => {
    const value = typeof settings[name] === "string" ? (settings[name] as string).trim().toLowerCase() : "";
    return values.some((v) => v.toLowerCase() === value);
};

// Why a node cannot be in a View tab, or null
export const nodeViewProblem = (type: string, settings: Record<string, unknown>): string | null => {
    const rule = Object.prototype.hasOwnProperty.call(VIEW_NODES, type) ? VIEW_NODES[type] : undefined;
    if (!rule) return `the nodes ${type} are only for Operate tabs`;
    const fits = (option: Record<string, string[]>) => Object.entries(option).every(([name, values]) => settingIn(settings, name, values));
    if (Object.entries(rule.not ?? {}).some(([name, values]) => settingIn(settings, name, values))) return rule.why ?? "";
    if (rule.only && !rule.only.some(fits)) return rule.why ?? "";
    return null;
};

// ── the editor ───────────────────────────────────────────────

// The settings that a new node has in a View tab: those of the palette, changed where they would not be allowed (Insert
// into Read). null: nodes of this type are not for View tabs
export const settingsInView = (type: string, settings: Record<string, unknown>): Record<string, unknown> | null => {
    if (nodeViewProblem(type, settings) === null) return settings;
    const [first] = VIEW_NODES[type]?.only ?? [];
    if (!first) return null;
    const changed = { ...settings, ...Object.fromEntries(Object.entries(first).map(([name, values]) => [name, values[0]])) };
    return nodeViewProblem(type, changed) === null ? changed : null;
};

// how each package is got one by one: Go().Fem()
const ACCESSORS: Record<string, string> = {
    Color: "color", Image: "image", Http: "http", KvStore: "kvStore", TabStore: "tabStore", Logger: "log", Time: "time",
    Utils: "utils", Yolo: "yolo", Dsp: "dsp", Fem: "fem", Geo: "geo",
};

export interface IScriptProblem {
    from: number;
    to: number;
    message: string;
}

// The functions of the library that a script calls and a View tab does not allow, with their place in it. It reads the
// text, so a package that travels through other variables escapes it: pipelines refuses the call when it is made.
export const viewScriptProblems = (script: string): IScriptProblem[] => {
    // (the comments and texts left blank, so that every place stays)
    const code = script.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, (text) => text.replace(/[^\n]/g, " "));
    const packages = new Map(Object.keys(VIEW_FUNCTIONS).map((pkg) => [pkg, pkg]));
    for (const [, name, accessor] of code.matchAll(/\b(\w+)\s*=\s*[\w().]*?\.?([A-Z]\w*)\(\s*\)\s*(?=[;\n,]|$)/g)) {
        if (ACCESSORS[accessor]) packages.set(name, ACCESSORS[accessor]);
    }
    for (const [, pkg, name] of code.matchAll(/\b(\w+)\s*:\s*(\w+)\s*(?=[,}][^;]*=\s*[\w().]*\.?All\(\))/g)) {
        if (VIEW_FUNCTIONS[pkg]) packages.set(name, pkg);
    }
    const problems: IScriptProblem[] = [];
    for (const match of code.matchAll(/(?<![\w.$])(\w+)\s*(?:\?\.|\.)\s*([A-Z]\w*)|\.\s*(\w+)\(\s*\)\s*\.\s*([A-Z]\w*)/g)) {
        const pkg = match[3] ? ACCESSORS[match[3]] : packages.get(match[1]);
        const fn = match[4] ?? match[2];
        if (!pkg || viewFunctionAllowed(pkg, fn)) continue;
        const to = match.index + match[0].length;
        problems.push({
            from: to - fn.length,
            to,
            message: `${pkg}.${fn} is not allowed in a View tab${pkg === "kvStore" ? ": use tabStore, the memory of the tab" : ": put it in an Operate tab"}`,
        });
    }
    return problems;
};

const SCRIPTS = ["onMessageScript", "onInitializationScript", "onStartScript"];

// Why a node of the editor cannot be in a View tab, its scripts included, or null
export const editorNodeProblem = (node: any): string | null => {
    const settings = node.data?.settings ?? {};
    const problem = nodeViewProblem(node.type, settings);
    if (problem !== null || node.type !== "Function") return problem;
    const functions = SCRIPTS.flatMap((name) => viewScriptProblems(typeof settings[name] === "string" ? settings[name] : ""));
    const names = Array.from(new Set(functions.map((p) => p.message.split(" ")[0])));
    return names.length > 0 ? `its script calls ${names.join(", ")}` : null;
};
