import { describe, expect, it } from "vitest";
import type { FemModelSummary } from "./femModelsApi";
import { CONTAINERS, OPTIONS, TreeOption, Values, addDatum, changeDatum, contextOf, firstValues, groupsFor, nextName, notHere, partsFor, placed, removeDatum, valuesOf } from "./treeOptions";
import { SETTINGS, changeSetting, settingsOf, unsaid } from "./treeSettings";
import gidTree from "./gidTree.json";
import { Json } from "./modelData";
import { Data, namesOf } from "./modelEdit";
import type { Geometry } from "./modelMesh";

const option = (title: string): TreeOption => OPTIONS.find((o) => o.title === title)!;
const shells: FemModelSummary = {
    dim: 3, dofs: ["ux", "uy", "uz", "rx", "ry", "rz"], types: { SHELL3D: 50, FRAME3D: 4 },
    modelGroups: {
        Walls: { elements: 40, area: 80, nodes: 50 }, Ground: { elements: 0, faces: 10, area: 20, nodes: 15 }, Beams: { elements: 4, length: 12, nodes: 8 },
        Fold: { elements: 0, lines: 4, length: 2, nodes: 5 }, Top: { elements: 0, nodes: 8 },
    },
};
const base: Data = { problem: "structural", materials: { C30: "C30/37" }, sections: { IPE: { shape: { profile: "IPE 200" } } }, functions: { gust: {} }, analysis: "static" };
const context = (data: Data = base, s = shells, geometry?: Geometry) => contextOf(data, s, namesOf(s), geometry);
const add = (title: string, values: Values, group: string, data = base, s = shells, name = ""): Data | string => {
    const c = context(data, s);
    const o = option(title);
    return addDatum(o, { ...firstValues(o, c), ...values }, c, group, partsFor(o, c).find((k) => c.kinds.get(group)?.includes(k)) ?? null, name);
};
const made = (root: string, ...of: Parameters<typeof add>) => {
    const data = add(...of);
    return typeof data === "string" ? data : data[root];
};

describe("the tree of the data", () => {
    it("is that of the problemtype femgo of GiD", () => {
        // what each field of GiD is here, when it is not one with its name
        const sameAs: Record<string, string> = { fix_ux: "ux", fix_uy: "uy", fix_uz: "uz", fix_rx: "rx", fix_ry: "ry", fix_rz: "rz", fluid_x: "fluid", fluid_y: "fluid", fluid_z: "fluid", series: "profile" };
        // the plasticity is of the properties, as in the data; and what is only of the window of GiD
        const not = ["plasticity", "hardening", "kinematic", "data", "active"];
        // (the surfaces of a contact are in its pair)
        const inside = ["contact_surfaces"];
        expect(Object.keys(gidTree.options)).toEqual([...CONTAINERS]);
        for (const [container, options] of Object.entries(gidTree.options)) {
            const here = OPTIONS.filter((o) => o.container === container && o.n);
            expect(here.map((o) => o.n)).toEqual(Object.keys(options).filter((n) => !inside.includes(n)));
            for (const [n, gid] of Object.entries(options as Record<string, { title: string; on: string[]; fields: Record<string, string> }>)) {
                const o = here.find((x) => x.n === n)!;
                if (inside.includes(n)) continue;
                expect(o.on, n).toEqual(gid.on.map((x) => ({ point: "points", line: "edges", surface: "faces", volume: "solids" })[x]));
                if (gid.title !== n) expect(o.title).toBe(gid.title);
                const keys = new Set(o.fields.map((f) => f.key));
                expect(Object.keys(gid.fields).filter((f) => !keys.has(sameAs[f] ?? f) && !not.includes(f)), n).toEqual([]);
            }
        }
        // the dimension is that of the mesh, the gravity of its loads, and what the results have is chosen when they are seen
        const other = (f: string) => f === "dimension" || f.startsWith("gravity") || f.startsWith("out_");
        for (const [place, fields] of Object.entries(gidTree.settings)) {
            const here = SETTINGS.filter((s) => s.place === place.split(" ")[0] && s.n);
            expect(here.map((s) => [s.n, s.label])).toEqual(Object.entries(fields).filter(([f]) => !other(f)));
        }
    });

    it("makes the data that femgo makes of a project of GiD", () => {
        expect(made("supports", "Fix constraints", {}, "Top")).toEqual([{ nodes: "Top", fix: "pinned" }]);
        expect(made("supports", "Fix constraints", { uz: "-2 mm", ux: "" }, "Top")).toEqual([{ nodes: "Top", fix: { uy: 0, uz: -0.002 } }]);
        expect(made("supports", "Fix constraints", { axes: "angle", angle: "30" }, "Top")).toEqual([{ nodes: "Top", fix: "pinned", angle: 30 }]);
        expect(made("springs", "Elastic constraints", { surface_kuz: "50 MN/m³", pushes: "+Z" }, "Ground")).toEqual([{ on: "Ground", per: "area", k: { uz: 5e7 }, unilateral: { uz: "+" } }]);
        expect(made("springs", "Elastic constraints", { line_kux: "3" }, "Fold")).toEqual([{ on: "Fold", per: "length", k: { ux: 3 } }]);
        expect(made("springs", "Elastic constraints", { kuz: "2 kN/m", krx: "5" }, "Top")).toEqual([{ nodes: "Top", k: { uz: 2000, rx: 5 } }]);
        expect(made("masses", "Added masses", { surface_m: "100" }, "Walls")).toEqual([{ on: "Walls", mPerArea: 100 }]);
        expect(made("loads", "Point loads", { fz: "-1 kN", case: "G" }, "Top")).toEqual([{ nodes: "Top", fz: -1000, case: "G" }]);
        expect(made("loads", "Bar loads", { qz: "-2 kN/m", axes: "local" }, "Beams")).toEqual([{ elements: "Beams", qz: -2000, axes: "local" }]);
        // (two loads, as in GiD)
        expect(made("loads", "Shell loads", { p: "1 kPa", qz: "-500" }, "Walls")).toEqual([{ elements: "Walls", p: 1000 }, { elements: "Walls", qz: -500 }]);
        expect(made("loads", "Shell loads", { kind: "hydrostatic", level: "4", fluid: "0, 0, 1" }, "Walls")).toEqual([{ elements: "Walls", hydrostatic: { level: 4, gamma: 9810, fluid: [0, 0, 1] } }]);
        expect(made("loads", "Edge loads", { qz: "-2 kN/m" }, "Fold")).toEqual([{ on: "Fold", per: "length", qz: -2000 }]);
        expect(made("loads", "Self weight", {}, "Walls")).toEqual([{ gravity: [0, 0, -9.81], elements: "Walls" }]);
        expect(made("loads", "Gravity (whole model)", {}, "")).toEqual([{ gravity: [0, 0, -9.81] }]);
        expect(made("lineHinges", "Line hinges of shells", { leaf: "Walls" }, "Fold")).toEqual([{ nodes: "Fold", elements: "Walls" }]);
        expect(made("properties", "Shells", { thickness: "20 cm", axes: "direction", orientation: "0 0 1" }, "Walls")).toEqual([
            { elements: "all", material: "C30", section: "IPE" },
            { elements: "Walls", material: "C30", thickness: 0.2, orientation: [0, 0, 1] },
        ]);
        expect((made("properties", "Bars", { release_start: "hinge", release_end: "semirigid", kz_end: "2 MN·m/rad" }, "Beams") as Json[])[1]).toEqual({
            elements: "Beams", elemType: "FRAME3D", material: "C30", section: "IPE", releases: { start: ["ry", "rz"], end: { rz: 2e6 } },
        });
        expect(made("materials", "Materials", { usual: "Custom material", E: "210 GPa", nu: "0.3" }, "", base, shells, "steel")).toMatchObject({ steel: { E: 2.1e11, nu: 0.3 } });
        expect(made("sections", "Sections", { shape: "tube", d: "100 mm", t: "5 mm" }, "", base, shells, "pipe")).toMatchObject({ pipe: { shape: { tube: [0.1, 0.005] } } });
        const heat = { ...base, problem: "thermal", analysis: "thermalTransient" };
        expect(made("temperatures", "Temperatures", { T: "0", function: "gust" }, "Top", heat)).toEqual([{ nodes: "Top", T: 0, function: "gust" }]);
        expect(made("loads", "Convection", {}, "Ground", heat)).toEqual([{ boundary: "Ground", h: 10, Tinf: 20 }]);
    });

    it("says what is wrong, and takes parameters", () => {
        expect(add("Point loads", {}, "Top")).toBe("Give a force or a moment");
        expect(add("Point loads", { fz: "a lot" }, "Top")).toContain("kN");
        expect(add("Fix constraints", { ux: "", uy: "", uz: "" }, "Top")).toBe("Give what it holds");
        expect(add("Shell loads", { kind: "hydrostatic", level: "4" }, "Walls")).toContain("point in the liquid");
        expect(add("Shells", { thickness: "-1" }, "Walls")).toContain("greater than 0");
        expect(add("Materials", { usual: "S275" }, "", base, shells, "C30")).toContain("already");
        expect(add("Materials", { usual: "S275" }, "", base, shells, "a.b")).toContain("name");
        expect(add("Shells", {}, "Walls", { problem: "structural" })).toContain("Choose its material");
        expect(made("loads", "Point loads", { fz: "{{param.wind}}" }, "Top")).toEqual([{ nodes: "Top", fz: "{{param.wind}}" }]);
    });

    it("shows each datum in its option, and loses nothing when it is changed", () => {
        const items: Record<string, [Json, string, boolean][]> = {
            properties: [
                [{ elements: "Walls", material: "C30", thickness: 0.2, elemType: "SHELL3D" }, "Shells", true],
                [{ elements: "Beams", material: "C30", section: "IPE", elemType: "TRUSS3D", only: "tension", prestress: 1e4 }, "Bars", true],
                [{ elements: "Beams", material: "C30", section: "IPE", releases: { end: "rz" } }, "Bars", false],
                [{ elements: "Beams", material: "C30", section: "IPE", plasticHinges: {} }, "Bars", true],
            ],
            supports: [
                [{ nodes: "Top", fix: "fixed" }, "Fix constraints", true],
                [{ nodes: "Top", fix: ["uz", "ux"], unilateral: "+" }, "Fix constraints", true],
                [{ nodes: [1, 2], fix: { ux: 0, uz: 0.01 } }, "Fix constraints", true],
                [{ nodes: "Top", fix: "rollerX" }, "Fix constraints", false],
            ],
            springs: [[{ on: "Ground", per: "area", k: { uz: 5e7 }, unilateral: { uz: "+" } }, "Elastic constraints", true], [{ on: "Ground", per: "area", k: { n: 1 } }, "Elastic constraints", false]],
            loads: [
                [{ elements: "Beams", qz: -10, case: "G" }, "Bar loads", true],
                [{ elements: "Walls", qx: 100 }, "Shell loads", true],
                [{ elements: "Walls", p: 100, qx: 5 }, "Shell loads", false],
                [{ elements: ["Walls", "Beams"], gravity: [0, 0, -9.81] }, "Self weight", true],
                [{ gravity: [0, 0, -9.81] }, "Gravity (whole model)", true],
                [{ boundary: "Ground", hydrostatic: { level: 3, gamma: 9810 } }, "Pressures on solids", true],
                [{ nodes: 7, fx: 1, fixed: true }, "Point loads", true],
                [{ elements: "Walls", strange: 1 }, "", false],
            ],
            materials: [], voltages: [[{ nodes: "Top", V: 1 }, "", false]],
        };
        const data: Data = { ...base, ...Object.fromEntries(Object.entries(items).filter(([, list]) => list.length > 0).map(([root, list]) => [root, list.map(([item]) => item)])) };
        const c = context(data);
        const { of, others } = placed(c);
        for (const [root, list] of Object.entries(items)) {
            list.forEach(([item, title, said], i) => {
                const path = `${root}[${i}]`;
                const [o, datum] = [...of].flatMap(([x, there]) => there.filter((d) => d.path === path).map((d) => [x, d] as const))[0] ?? [];
                expect(o?.title ?? "", path).toBe(title);
                if (!o || !datum) return expect(Object.values(others).flat().map((d) => d.path)).toContain(path);
                const values = valuesOf(o, item, c);
                expect(values !== null, path).toBe(said);
                if (!values) return;
                const target = (item as Data).nodes ?? (item as Data).elements ?? (item as Data).on ?? (item as Data).boundary ?? "";
                const kind = { per: (item as Data).per }.per === "area" ? "faces" : "points";
                const again = (changeDatum(o, datum, values, c, target as Json, kind) as Data)[root] as Json[];
                // (the order of what is held is that of the degrees of freedom)
                expect(again[i], path).toEqual(path === "supports[1]" ? { ...(item as object), fix: ["ux", "uz"] } : item);
            });
        }
        const names = Object.fromEntries([...of].map(([o, list]) => [o.title, list.map((d) => d.name)]));
        expect(names["Self weight"]).toEqual(["Walls, Beams"]);
        expect(names["Gravity (whole model)"]).toEqual(["The whole model"]);
        expect(names.Materials).toEqual(["C30"]);
    });

    it("offers what each model can take", () => {
        const solid: FemModelSummary = { dim: 3, unmeshed: true, dofs: ["ux", "uy", "uz"] };
        const geometry = { from: "cad", unmeshed: true, solids: [{}], groups: { Body: { kind: "solids", tags: [1] }, Front: { kind: "faces", tags: [2] }, Rim: { kind: "edges", tags: [3] } } } as unknown as Geometry;
        const c = context({ problem: "structural", materials: { S: "S275" } }, solid, geometry);
        expect([notHere(option("Shells"), c), notHere(option("Solids"), c), notHere(option("Pressures on solids"), c)]).toEqual(["", "", ""]);
        expect([groupsFor(option("Solids"), null, c), groupsFor(option("Fix constraints"), "faces", c), groupsFor(option("Pressures on solids"), null, c), groupsFor(option("Self weight"), null, c)]).toEqual([["Body"], ["Front"], ["Front"], ["Body", "Front", "Rim"]]);
        expect(partsFor(option("Self weight"), c)).toEqual(["edges", "faces", "solids"]);
        // one that came with its mesh keeps its elements
        expect(notHere(option("Solids"), context())).toBe("The elements of this model are shells and bars.");
        // the nodes of a solid do not turn
        expect(option("Fix constraints").fields.filter((f) => f.show?.({}, c, "faces") ?? true).map((f) => f.key)).toEqual(["ux", "uy", "uz", "axes"]);
        // a surface that is not of elements has no weight
        expect(groupsFor(option("Self weight"), null, context())).toEqual(["Walls", "Beams"]);
        const flat = context({ problem: "structural" }, { dim: 2, types: { TR03: 9 } });
        expect(partsFor(option("Pressures on solids"), flat)).toEqual(["edges"]);
        expect(OPTIONS.filter((o) => o.show(flat)).map((o) => o.title)).not.toContain("Shells");
    });

    it("knows what each part of a CAD file is by its properties", () => {
        const geometry = { from: "cad", solids: [{}], faces: [{ tag: 2 }, { tag: 3 }], groups: { Body: { kind: "solids", tags: [1] }, Front: { kind: "faces", tags: [2] }, Side: { kind: "faces", tags: [3] }, Rim: { kind: "edges", tags: [3] } } } as unknown as Geometry;
        const s: FemModelSummary = { dim: 3, unmeshed: true };
        const data: Data = { ...base, properties: [{ elements: "Body", material: "C30" }, { elements: "Front", material: "C30", thickness: 0.1 }], loads: [{ elements: "Front", qz: 1 }, { elements: "Rim", qz: 1 }, { elements: "Side", p: 1 }] };
        const c = context(data, s, geometry);
        const titles = (x: typeof c) => Object.fromEntries([...placed(x).of].filter(([, list]) => list.length > 0).map(([o, list]) => [o.title, list.map((d) => d.name)]));
        expect(titles(c)).toMatchObject({ Solids: ["Body"], Shells: ["Front"], "Shell loads": ["Front", "Side"], "Bar loads": ["Rim"] });
        expect([...c.families]).toEqual(["solids", "shells"]);
        const give = (title: string, group: string, values: Values = {}) => addDatum(option(title), { ...firstValues(option(title), c), ...values }, c, group, null) as Data;
        // (no part without properties is given any)
        expect((give("Membranes", "Side").properties as Json[]).slice(2)).toEqual([{ elements: "Side", elemType: "MEMBRANE3", material: "C30", thickness: 0.001 }]);
        expect((give("Bars", "Rim").properties as Json[])[2]).toEqual({ elements: "Rim", elemType: "FRAME3D", material: "C30", section: "IPE" });
        expect(titles(context(give("Membranes", "Side"), s, geometry)).Membranes).toEqual(["Side"]);
        // the contact of shells is with their elements; that of a body, with its faces
        const pair = addDatum(option("Pairs"), { ...firstValues(option("Pairs"), c), slave: "Front", master: "Side", master_body: "Body", friction: "0.3" }, c, "", null) as Data;
        expect(pair.contacts).toEqual([{ slave: { elements: "Front" }, master: { boundary: "Side", elements: "Body" }, friction: 0.3 }]);
        const there = context(pair, s, geometry);
        expect(valuesOf(option("Pairs"), (pair.contacts as Json[])[0], there)).toMatchObject({ of: "two", slave: "Front", master_body: "Body", friction: "0.3" });
        expect(titles(there).Pairs).toEqual(["Front – Side – Body"]);
    });

    it("has the cases, the combinations and the functions of time", () => {
        expect(made("loadCases", "Load cases", { type: "variable", group: "wind" }, "", base, shells, "W")).toEqual({ W: { type: "variable", psi0: 0.7, psi1: 0.5, psi2: 0.3, group: "wind" } });
        const data: Data = { ...base, loads: [{ nodes: "Top", fx: 1, case: "G" }, { nodes: "Top", fx: 1, case: "Q" }], combinations: [{ rule: "ULS" }, { name: "both", factors: { G: 1.35, Q: 1.5 } }, { rule: "SLS", label: "x" }] };
        const c = context(data);
        expect(firstValues(option("Combinations"), c)).toEqual({ name: "Combination 1", factors: "G: 1, Q: 1" });
        expect(add("Combinations", { factors: "G: 1.35, Z: 2" }, "", data)).toBe("No load has the case Z: there are G, Q");
        expect((made("combinations", "Combinations", { name: "one", factors: "G: 1.35; Q = 1.5" }, "", data) as Json[]).at(-1)).toEqual({ name: "one", factors: { G: 1.35, Q: 1.5 } });
        // the rules are switches; one with something else is not lost
        const { of, others } = placed(c);
        expect(of.get(option("Combinations"))!.map((d) => d.name)).toEqual(["both"]);
        expect(others.Combinations.map((d) => d.path)).toEqual(["combinations[2]"]);
        const moving = { ...base, analysis: { type: "transient", dt: 0.1, steps: 10 } };
        expect(made("functions", "Time functions", { type: "table", table: "0 0\n1 2" }, "", moving, shells, "push")).toMatchObject({ push: { type: "table", t: [0, 1], v: [0, 2] } });
        expect(made("functions", "Time functions", { type: "harmonic", frequency: "2" }, "", moving, shells, "push")).toMatchObject({ push: { type: "harmonic", frequency: 2, phase: 0 } });
        const wave = { type: "table", dt: 0.1, v: [0, 1, 0] };
        const ramp = { type: "ramp", t0: 0, t1: 2 };
        expect([valuesOf(option("Time functions"), wave, c), valuesOf(option("Time functions"), ramp, c)?.t1]).toEqual([null, "2"]);
    });

    it("gives plastic hinges and plasticity", () => {
        expect((made("properties", "Bars", { plasticHinges: "1", Mpz: "250 kN·m", capacity: "0.03" }, "Beams") as Json[])[1]).toMatchObject({ plasticHinges: { Mp: { z: 250000 }, capacity: 0.03 } });
        expect((made("properties", "Shells", { plasticity: "1", hardening: "2 GPa" }, "Walls") as Json[])[1]).toMatchObject({ plasticity: { hardening: 2e9 } });
        const item = { elements: "Walls", material: "C30", thickness: 0.2, plasticity: { fy: 3e8, kinematic: 0.5 } };
        expect(valuesOf(option("Shells"), item, context())).toMatchObject({ plasticity: "1", fy: "3e8", kinematic: "0.5" });
        expect(valuesOf(option("Shells"), { ...item, plasticity: { rare: 1 } }, context())).toBeNull();
    });

    it("names the groups, and takes away the one of a datum that goes", () => {
        expect(nextName("Fix constraints", ["Fix constraints 1", "Fix constraints 3"])).toBe("Fix constraints 2");
        const recipe = { groups: { "Point loads 1": { points: [] }, mine: { points: [] } } };
        const data: Data = { loads: [{ nodes: "Point loads 1", fx: 1 }, { nodes: "mine", fx: 1 }] };
        const o = option("Point loads");
        const datum = (i: number) => ({ path: `loads[${i}]`, name: "", item: (data.loads as Json[])[i] });
        expect(removeDatum(o, datum(0), data, recipe)).toEqual({ data: { loads: [{ nodes: "mine", fx: 1 }] }, recipe: { groups: { mine: { points: [] } }, sizes: undefined } });
        expect(removeDatum(o, datum(1), data, recipe).recipe).toBe(recipe);
        const twice = { ...data, supports: [{ nodes: ["Point loads 1"], fix: "fixed" }] };
        expect(removeDatum(o, datum(0), twice, recipe).recipe).toBe(recipe);
        expect(removeDatum(o, datum(0), { loads: [datum(0).item] }, recipe).data).toEqual({});
    });
});

describe("the values of all of the model", () => {
    const setting = (label: string, place = "Analysis") => SETTINGS.find((s) => s.label === label && s.place === place)!;
    const change = (data: Data, label: string, text: string, place?: string) => changeSetting(setting(label, place), context(data), text);
    const shown = (data: Data) => Object.fromEntries(settingsOf("Analysis", context(data)).map((x) => [x.setting.n, x.value]));

    it("change with their analysis, and lose nothing that they do not know", () => {
        const moving = change(base, "Type", "transient") as Data;
        expect(moving.analysis).toEqual({ type: "transient", dt: 0.01, steps: 100 });
        expect(shown(moving)).toMatchObject({ dt: "0.01", method: "direct", damping: "none" });
        const damped = change(moving, "Damping", "rayleigh") as Data;
        expect((change(damped, "Rayleigh f2 (Hz)", "20") as Data).analysis).toMatchObject({ damping: { rayleigh: { f1: 1, f2: 20 } } });
        expect((change(damped, "Damping", "none") as Data).analysis).toEqual(moving.analysis);
        expect((change(moving, "Method", "explicit") as Data).analysis).toMatchObject({ method: "explicit", geometry: "nonlinear" });
        // those that only it had go with it; the one without a field stays
        const back = change({ ...damped, analysis: { ...(damped.analysis as object), monitor: { node: 1, dof: "uy" } } }, "Type", "static") as Data;
        expect(back.analysis).toEqual({ type: "static", monitor: { node: 1, dof: "uy" } });
        expect(unsaid("Analysis", context(back))).toEqual([["analysis.monitor", { node: 1, dof: "uy" }]]);
        expect((change(base, "Problem", "thermal", "Problem") as Data).analysis).toBe("static");
        expect((change(moving, "Problem", "thermal", "Problem") as Data).analysis).toEqual({ type: "static" });
    });

    it("say what is wrong", () => {
        const moving = change(base, "Type", "transient") as Data;
        expect(change(moving, "Time step (s)", "")).toBe("Time step (s): it is missing");
        expect(change(moving, "Steps", "1.5")).toBe("Steps is a whole number");
        expect((change(moving, "Time step (s)", "{{param.dt}}") as Data).analysis).toMatchObject({ dt: "{{param.dt}}" });
    });

    it("give an imperfection its amplitude", () => {
        const large = change(base, "Geometry", "nonlinear") as Data;
        const bent = change(large, "Imperfection: mode", "1") as Data;
        expect(bent.analysis).toMatchObject({ imperfection: { mode: 1, amplitude: 0.001 } });
        expect((change(bent, "Imperfection: mode", "") as Data).analysis).toEqual(large.analysis);
        expect((change(bent, "Geometry", "linear") as Data).analysis).toEqual({ type: "static" });
        // a list of them is not of the fields, and is not lost
        const two = { ...base, analysis: { type: "static", geometry: "nonlinear", imperfection: [{ mode: 1, amplitude: 1 }] } };
        expect(shown(two).imperfectionMode).toBeNull();
        expect(unsaid("Analysis", context(two)).map(([path]) => path)).toEqual(["analysis.imperfection"]);
    });

    it("keep the complete results every so many steps", () => {
        const moving: Data = { ...base, analysis: { type: "transient", dt: 0.1, steps: 25 } };
        const kept = change(moving, "Complete results", "every", "Output") as Data;
        expect((kept.output as { fields: number[] }).fields).toHaveLength(25);
        const ten = change(kept, "Results every (steps)", "10", "Output") as Data;
        expect(ten.output).toEqual({ fields: [1, 2, 2.5] });
        // with other steps, they go with them
        expect((change(ten, "Time step (s)", "0.2") as Data).output).toEqual({ fields: [2, 4, 5] });
        expect((change(ten, "Complete results", "none", "Output") as Data).output).toBeUndefined();
    });

    it("have the combinations of EN 1990 as switches", () => {
        const ruled = change({ ...base, combinations: [{ name: "a", factors: { G: 1 } }] }, "SLS characteristic", "1", "Combinations") as Data;
        const both = change(ruled, "ULS (EN 1990 6.10)", "1", "Combinations") as Data;
        expect(both.combinations).toEqual([{ rule: "ULS" }, { rule: "SLS" }, { name: "a", factors: { G: 1 } }]);
        expect((change(both, "SLS characteristic", "", "Combinations") as Data).combinations).toEqual([{ rule: "ULS" }, { name: "a", factors: { G: 1 } }]);
    });
});
