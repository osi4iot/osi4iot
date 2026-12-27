// Checks that each table, view and function of the schema platform that the code names is made by
// src/initialization/schema, and that nothing names the schemas of before. Run it with `pnpm check:schema`.
import fs from "fs";
import path from "path";

const SRC = path.join(__dirname, "../src");
const SCHEMA = path.join(SRC, "initialization/schema");

const filesOf = (dir: string): string[] =>
	fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const file = path.join(dir, entry.name);
		if (entry.isDirectory()) return filesOf(file);
		return file.endsWith(".ts") ? [file] : [];
	});

const made = new Set<string>();
for (const file of filesOf(SCHEMA)) {
	const text = fs.readFileSync(file, "utf8");
	for (const [, name] of text.matchAll(/CREATE (?:OR REPLACE )?(?:TABLE|VIEW|FUNCTION)\s+(?:IF NOT EXISTS\s+)?platform\."?(\w+)/g)) made.add(name);
}

let failed = 0;
for (const file of filesOf(SRC)) {
	if (file.startsWith(SCHEMA)) continue;
	fs.readFileSync(file, "utf8")
		.split("\n")
		.forEach((line, index) => {
			for (const [, schema, name] of line.matchAll(/\b(grafanadb|platform)\."?([a-z_0-9]+)\b/g)) {
				if (schema === "platform" && made.has(name)) continue;
				failed++;
				console.error(`${path.relative(SRC, file)}:${index + 1}: ${schema}.${name}`);
			}
		});
}
if (failed > 0) {
	console.error(`${failed} names that the schema platform does not have`);
	process.exit(1);
}
console.log(`ok    ${made.size} tables, views and functions of the schema platform`);
