// Checks the built-in skills (src/components/skill/builtinSkills.ts) as admin_api does when it writes them to the
// bucket at start (seedBuiltinSkills): one that does not pass is not written, and the agents keep its earlier version
// without any other sign than a line in the log. Run it with `pnpm check:skills` before building the image.
import { BUILTIN_SKILLS } from "../src/components/skill/builtinSkills";
import { PIPELINE_SKILL_PROBLEMS } from "../src/components/skill/builtinPipelineSkill";
import { validateSkillFiles } from "../src/components/skill/skillFormat";

let failed = 0;
for (const builtin of BUILTIN_SKILLS) {
	try {
		const { frontmatter } = validateSkillFiles(builtin.name, builtin.files);
		console.log(`ok    ${builtin.name} ${frontmatter.version ?? ""}`);
	} catch (error) {
		failed++;
		console.error(`FAIL  ${builtin.name}: ${(error as Error).message}`);
	}
}
for (const problem of PIPELINE_SKILL_PROBLEMS) {
	failed++;
	console.error(`FAIL  ${problem}`);
}
if (failed > 0) {
	console.error(`${failed} built-in skill(s) would not be written to the bucket`);
	process.exit(1);
}
