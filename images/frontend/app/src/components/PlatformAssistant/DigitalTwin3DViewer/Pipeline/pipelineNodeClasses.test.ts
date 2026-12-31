import { describe, expect, it } from "vitest";
import { VIEW_FUNCTIONS, VIEW_NODES, editorNodeProblem, nodeViewProblem, settingsInView, viewScriptProblems } from "./pipelineNodeClasses";
import { NODE_TYPES } from "./NodePalette";

// (the types of Node are not those of the app; vitest runs in images/frontend/app)
interface NodeFs {
    readFileSync: (path: string, encoding: "utf8") => string;
}
const node = globalThis as unknown as { process: { getBuiltinModule: (id: string) => NodeFs } };
const shared = JSON.parse(node.process.getBuiltinModule("node:fs").readFileSync("../../../docs/pipeline_node_classes.json", "utf8"));

describe("What a View tab may have", () => {
    it("is as in docs/pipeline_node_classes.json, as in pipelines and admin_api", () => {
        expect(VIEW_NODES).toEqual(shared.nodes);
        expect(VIEW_FUNCTIONS).toEqual(
            Object.fromEntries(Object.entries(shared.functions).map(([pkg, names]) => [pkg, names === "*" ? ["*"] : names])),
        );
        for (const { type, settings, view } of shared.cases) {
            expect(nodeViewProblem(type, settings) === null, `${type} ${JSON.stringify(settings)}`).toBe(view);
        }
    });

    it("says something of each type of the palette", () => {
        const known = new Set([...Object.keys(shared.nodes), ...shared.cases.map((c: any) => c.type)]);
        expect(NODE_TYPES.filter((type) => !known.has(type))).toEqual([]);
    });

    it("changes the settings of a new node where it can", () => {
        expect(settingsInView("IoTDb", { action: "Insert", queryMode: "static_query", sqlQuery: "SELECT 1" })).toEqual({
            action: "Read",
            queryMode: "static_query",
            sqlQuery: "SELECT 1",
        });
        expect(settingsInView("AssetState", { action: "Set or update state of current asset" })?.action).toBe("Get state of current asset");
        expect(settingsInView("Alarm", {})).toBeNull();
    });

    it("finds the functions that a script may not call, and where", () => {
        const names = (script: string) => viewScriptProblems(script).map(({ from, to }) => script.slice(from, to));
        expect(names(`const { fem, kvStore } = Go().All();
            // fem.Solve(model)
            log.Infof("fem.Solve(model)");
            const r = fem.Solve(model); kvStore.SetValue("a", 1); kvStore.GetNumberValue("a"); fem.Points(study);`)).toEqual(["Solve", "SetValue"]);
        expect(names(`const go = Go(); const f = go.Fem(); f.ViewerUpdate(m);\n Go().Http().Post(url);`)).toEqual(["ViewerUpdate", "Post"]);
        expect(names(`const { fem: solver, geo } = Go().All(); solver.Solve(m); geo.SaveToSlide("s1"); geo.Grid({});`)).toEqual(["Solve", "SaveToSlide"]);
        expect(names(`const { tabStore } = Go().All(); tabStore.SetValue("a", 1); model.Solve();`)).toEqual([]);
        expect(editorNodeProblem({ type: "Function", data: { settings: { onMessageScript: "fem.Solve(m)" } } })).toBe("its script calls fem.Solve");
    });
});
