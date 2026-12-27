// Checks that the code names each table in its schema (docs/arquitectura_cuentas.md §14.1): those of the platform in
// platform (PLATFORM_TABLES), those of Grafana in grafanadb. A table of the platform read in grafanadb works while its
// view is there, and breaks when it goes. Run it with `pnpm check:schema`.
import fs from "fs";
import path from "path";

process.env.NODE_ENV = process.env.NODE_ENV ?? "development";

const SRC = path.join(__dirname, "../src");
const SCHEMA_FILE = path.join(SRC, "initialization/platformSchema.ts");

// (read as text: importing the file opens the pools of the databases)
const listOf = (name: string): string[] => {
	const list = new RegExp(`${name} = \\[([^\\]]*)\\]`).exec(fs.readFileSync(SCHEMA_FILE, "utf8"));
	if (!list) throw new Error(`${name} is not in platformSchema.ts`);
	return Array.from(list[1].matchAll(/"(\w+)"/g), (match) => match[1]);
};
const platform = new Set([...listOf("PLATFORM_TABLES"), ...listOf("PLATFORM_FUNCTIONS"), "asset_graph_parent"]);

const filesOf = (dir: string): string[] =>
	fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const file = path.join(dir, entry.name);
		if (entry.isDirectory()) return filesOf(file);
		return file.endsWith(".ts") && file !== SCHEMA_FILE ? [file] : [];
	});

let failed = 0;
for (const file of filesOf(SRC)) {
	fs.readFileSync(file, "utf8")
		.split("\n")
		.forEach((line, index) => {
			for (const [, schema, name] of line.matchAll(/\b(grafanadb|platform)\."?([a-z_0-9]+)\b/g)) {
				if ((schema === "platform") === platform.has(name)) continue;
				failed++;
				console.error(`${path.relative(SRC, file)}:${index + 1}: ${schema}.${name}`);
			}
		});
}
if (failed > 0) {
	console.error(`${failed} tables named in the schema that is not theirs`);
	process.exit(1);
}
console.log(`ok    ${platform.size} tables and functions of the platform, each in its schema`);
