// Checks that what a View tab of a pipeline may have is the same here as in docs/pipeline_node_classes.json, with which
// pipelines and the frontend compare theirs too. Run it with `pnpm check:classes`.
import fs from "fs";
import path from "path";
import { isDeepStrictEqual } from "util";
import { nodeViewProblem, VIEW_NODES } from "../src/components/digitalTwin/pipelineNodeClasses";

interface ICase {
	type: string;
	settings: Record<string, unknown>;
	view: boolean;
}

const file = path.join(__dirname, "../../../docs/pipeline_node_classes.json");
const { nodes, cases } = JSON.parse(fs.readFileSync(file, "utf8")) as { nodes: typeof VIEW_NODES; cases: ICase[] };

const problems: string[] = [];
for (const type of new Set([...Object.keys(nodes), ...Object.keys(VIEW_NODES)])) {
	if (!isDeepStrictEqual(nodes[type], VIEW_NODES[type])) problems.push(`the rule of ${type} is not that of the file`);
}
for (const { type, settings, view } of cases) {
	if ((nodeViewProblem(type, settings) === null) !== view) problems.push(`${type} ${JSON.stringify(settings)} should ${view ? "" : "not "}be in a View tab`);
}
if (problems.length > 0) {
	console.error(problems.join("\n"));
	process.exit(1);
}
console.log(`${Object.keys(VIEW_NODES).length} types of node and ${cases.length} cases, as in docs/pipeline_node_classes.json`);
