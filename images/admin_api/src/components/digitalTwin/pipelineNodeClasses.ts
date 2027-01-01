// What a View tab of a pipeline may have (docs/pestanas_pipeline.md §4): it shows, and neither changes the state of the
// digital twin nor calculates. It is a list of what is allowed: a type of node that is not here is only for Operate tabs.
//
// The same table is in pipelines (common/node_classes.go) and the frontend (pipelineNodeClasses.ts); `pnpm check:classes`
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

const settingIn = (settings: Record<string, unknown>, name: string, values: string[]): boolean => {
	const value = typeof settings[name] === "string" ? settings[name].trim().toLowerCase() : "";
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
