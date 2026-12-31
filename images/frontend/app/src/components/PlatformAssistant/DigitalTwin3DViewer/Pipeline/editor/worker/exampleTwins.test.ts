import { describe, expect, it } from "vitest";
import { getDiagnostics } from "./LanguageServer";
import { type StoredTab, tabsOfFile } from "../../pipelineFile";
import { nodeViewProblem, viewScriptProblems } from "../../pipelineNodeClasses";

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

const tabs = (): { where: string; tab: StoredTab }[] =>
    fs
        .readdirSync(EXAMPLES)
        .filter((twin) => fs.existsSync(EXAMPLES + "/" + twin + "/pipeline.yml"))
        .flatMap((twin) => (tabsOfFile(fs.readFileSync(EXAMPLES + "/" + twin + "/pipeline.yml", "utf8")) ?? []).map((tab) => ({ where: twin + " › " + tab.name, tab })));

const scriptOf = (node: { type: string; settings: string }): string =>
    node.type === "Function" ? ((JSON.parse(node.settings) as { onMessageScript?: string }).onMessageScript ?? "") : "";

describe("the pipelines of the example twins", () => {
    it("have no errors in the scripts of their Function nodes", () => {
        const all = tabs().flatMap(({ where, tab }) =>
            tab.nodes.filter((node) => scriptOf(node)).map((node) => ({ where: where + " › " + node.name, script: scriptOf(node) })),
        );
        const problems: string[] = [];
        for (const { where, script } of all) {
            for (const d of getDiagnostics(script)) problems.push(where + ": " + d.message);
        }
        expect(all.length).toBeGreaterThan(100);
        expect(problems).toEqual([]);
        // (more than a hundred scripts: with the other tests at the same time it takes more than the usual 5 s)
    }, 30_000);

    it("have in their View tabs only what a View tab may have", () => {
        const views = tabs().filter(({ tab }) => tab.class === "View");
        expect(views.length).toBeGreaterThanOrEqual(5);
        const problems = views.flatMap(({ where, tab }) =>
            tab.nodes.flatMap((node) => [
                ...[nodeViewProblem(node.type, JSON.parse(node.settings))].filter(Boolean).map((why) => `${where} › ${node.name}: ${why}`),
                ...viewScriptProblems(scriptOf(node)).map(({ message }) => `${where} › ${node.name}: ${message}`),
            ]),
        );
        expect(problems).toEqual([]);
    });

    it("have each link with its pair, and none from View to Operate", () => {
        for (const twin of new Set(tabs().map(({ where }) => where.split(" › ")[0]))) {
            const own = tabs().filter(({ where }) => where.startsWith(twin + " › "));
            const links = (type: string) =>
                own.flatMap(({ tab }) =>
                    tab.nodes.filter((node) => node.type === type).map((node) => ({ name: (JSON.parse(node.settings) as { linkName: string }).linkName, class: tab.class })),
                );
            const ins = new Map(links("LinkIn").map((link) => [link.name, link.class]));
            for (const out of links("LinkOut")) {
                expect(ins.has(out.name), `${twin}: ${out.name}`).toBe(true);
                expect(out.class === "View" && ins.get(out.name) === "Operate", `${twin}: ${out.name}`).toBe(false);
            }
        }
    });
});
