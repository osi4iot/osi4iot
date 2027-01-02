// Checks that what a View tab of a pipeline may have is the same here as in docs/pipeline_node_classes.json, with which
// pipelines and the frontend compare theirs too. Run it with `pnpm check:classes`.
import fs from "fs";
import path from "path";
import { isDeepStrictEqual } from "util";
import { nodeViewProblem, VIEW_NODES } from "../src/components/digitalTwin/pipelineNodeClasses";
import { FOLDER_TOPICS } from "../src/components/groupRole/folderTopics";
import { groupSubjectProblem } from "../src/components/digitalTwin/pipelineSubjects";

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
// and the subjects that may be written in them, as in docs/pipeline_subjects.json
interface ISubjectCase {
	subject: string;
	adminGroup?: boolean;
	listen: boolean;
	publish: boolean;
}
const subjects = (JSON.parse(fs.readFileSync(path.join(__dirname, "../../../docs/pipeline_subjects.json"), "utf8")) as { cases: ISubjectCase[] }).cases;
for (const { subject, adminGroup, ...may } of subjects) {
	for (const how of ["listen", "publish"] as const) {
		const problem = groupSubjectProblem(subject, { groupUid: "g1", isAdminGroup: adminGroup }, how === "publish");
		if ((problem === null) !== may[how]) problems.push(`a pipeline should ${may[how] ? "" : "not "}${how} to "${subject}"`);
	}
}
// and the topics of a role by folders, as in docs/role_folder_subjects.json
const { see, edit } = JSON.parse(fs.readFileSync(path.join(__dirname, "../../../docs/role_folder_subjects.json"), "utf8")) as Record<string, unknown>;
if (!isDeepStrictEqual(FOLDER_TOPICS, { see, edit })) problems.push("the topics of a role by folders are not those of docs/role_folder_subjects.json");
if (problems.length > 0) {
	console.error(problems.join("\n"));
	process.exit(1);
}
console.log(`${Object.keys(VIEW_NODES).length} types of node and ${cases.length} cases, as in docs/pipeline_node_classes.json; ${subjects.length} subjects, as in docs/pipeline_subjects.json`);
