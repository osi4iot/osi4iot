import { describe, expect, it } from "vitest";
import YAML from "yaml";
import { getDiagnostics } from "./LanguageServer";

// The Function nodes of the example twins of the repository (digital_twin_examples/*/pipeline.yml) open in the editor
// without errors: what the editor marks is what a user who opens them sees.

// (the types of Node are not those of the app; vitest runs in images/frontend/app)
interface NodeFs {
    readFileSync: (path: string, encoding: "utf8") => string;
    readdirSync: (path: string) => string[];
    existsSync: (path: string) => boolean;
}
const node = globalThis as unknown as { process: { getBuiltinModule: (id: string) => NodeFs } };
const fs = node.process.getBuiltinModule("node:fs");
const EXAMPLES = "../../../digital_twin_examples";

const scripts = (): { where: string; script: string }[] => {
    const out: { where: string; script: string }[] = [];
    for (const twin of fs.readdirSync(EXAMPLES)) {
        const file = EXAMPLES + "/" + twin + "/pipeline.yml";
        if (!fs.existsSync(file)) continue;
        const pipeline = YAML.parse(fs.readFileSync(file, "utf8")) as { nodes?: { name: string; type: string; settings?: Record<string, unknown> }[] };
        for (const node of pipeline.nodes ?? []) {
            const script = node.settings?.onMessageScript;
            if (node.type === "Function" && typeof script === "string") out.push({ where: twin + " › " + node.name, script });
        }
    }
    return out;
};

describe("the Function nodes of the example twins", () => {
    it("have no errors in the editor", () => {
        const all = scripts();
        const problems: string[] = [];
        for (const { where, script } of all) {
            for (const d of getDiagnostics(script)) problems.push(where + ": " + d.message);
        }
        expect(all.length).toBeGreaterThan(100);
        expect(problems).toEqual([]);
        // (more than a hundred scripts: with the other tests at the same time it takes more than the usual 5 s)
    }, 30_000);
});
