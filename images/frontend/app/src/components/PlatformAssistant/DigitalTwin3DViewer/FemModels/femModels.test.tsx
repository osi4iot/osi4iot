import { act, fireEvent, render, screen } from "@testing-library/react";
import { strToU8 } from "fflate";
import { describe, expect, it, vi } from "vitest";
import FemModelData, { Groups } from "./FemModelData";
import { ROOTS } from "./treeOptions";
import { ModelDataProvider } from "./modelValues";
import { fileNameOf, joinModel, modelNameOf, sourceOf } from "./femModelsApi";
import { itemSummary, numberText, otherData, unitOf } from "./modelData";
import { colourOf, describeElement, highlightOf, inRuns, ModelView, unpackView } from "./modelView";

const pack = (list: Uint32Array | Float32Array) => btoa(String.fromCharCode(...new Uint8Array(list.buffer)));
const u = (...n: number[]) => pack(Uint32Array.from(n));
const f = (...n: number[]) => pack(Float32Array.from(n));

// two triangles (elements 0 and 1) and a bar (element 2)
const view: ModelView = {
    version: 1,
    dim: 3,
    points: f(0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0),
    nodes: u(0, 1, 2, 7),
    triangles: u(0, 1, 2, 0, 2, 3),
    triangleElements: u(0, 1),
    triangleQuality: f(1, 0.1),
    edges: u(0, 1, 1, 2, 2, 0, 2, 3, 3, 0),
    lines: u(0, 3),
    lineElements: u(2),
    selections: {
        "elementSets.all": { elements: [0, 3] },
        "elementSets.bar": { elements: [2, 1] },
        "sets.base": { nodes: [0, 2] },
        "loads[0]": { boundary: [0, 3] },
        "properties[0]": { elements: [0, 3] },
        "properties[1]": { elements: [1, 1] },
    },
    symbols: [],
};
const data = {
    problem: "structural",
    materials: { steel: { E: 210e9 }, wood: { E: 1e10 } },
    properties: [{ elements: "all", material: "steel" }, { elements: "b", material: "wood" }],
    loads: [{ boundary: { z: 1 }, p: 1000 }],
};

describe("the drawing of a FEM model", () => {
    const d = unpackView(view);

    it("is unpacked, a list of zeros too", () => {
        expect([...d.triangles]).toEqual([0, 1, 2, 0, 2, 3]);
        expect([...unpackView({ ...view, triangleQuality: undefined }).triangleQuality]).toEqual([0, 0]);
        expect([4, 5, 6, 7, 9, 10].map((n) => inRuns([5, 2, 9, 1], n))).toEqual([false, true, true, false, true, false]);
    });

    it("is coloured by the part of each element", () => {
        expect(colourOf(d, data, "group").legend.map((l) => l.label)).toEqual(["bar", "all"]);
        const byMaterial = colourOf(d, data, "material");
        expect(byMaterial.legend.map((l) => l.label)).toEqual(["steel", "wood"]);
        expect(byMaterial.triangles.slice(0, 3)).not.toEqual(byMaterial.triangles.slice(9, 12));
        expect(colourOf(d, data, "section").legend.map((l) => l.label)).toEqual(["Without section"]);
        expect(colourOf(d, data, "quality").triangles.slice(0, 3)).not.toEqual(colourOf(d, data, "quality").triangles.slice(9, 12));
        expect(describeElement(d, data, 1)).toEqual(["Element 1", "material: wood", "groups: all"]);
    });

    it("highlights elements, nodes and faces", () => {
        expect([...highlightOf(d, d.selections["elementSets.bar"])!.lines]).toEqual([0, 3]);
        expect(highlightOf(d, d.selections["sets.base"])!.points).toHaveLength(6);
        expect([...highlightOf(d, d.selections["loads[0]"])!.triangles]).toEqual([0, 1, 2]);
        expect(highlightOf(d, { nodes: [50, 3] })).toBeNull();
    });
});

describe("the data of a FEM model", () => {
    it("are all in a section, or in the tree", () => {
        const whole = { ...data, scene: { shellSize: 1 }, rare: 5, supports: [], functions: { f: { t: [0, 1] } } };
        const inTree: string[] = Object.values(ROOTS).flat();
        const settings = ["problem", "planeType", "analysis", "output"];
        expect([...otherData(whole).map((e) => e.key), ...[...inTree, ...settings].filter((key) => key in whole)].sort()).toEqual(Object.keys(whole).sort());
        expect(otherData(whole).map((e) => e.key)).toEqual(["scene", "rare"]);
    });

    it("have units and summaries", () => {
        expect([unitOf("materials.steel.E"), unitOf("loads[3].fx"), unitOf("materials.steel.nu"), unitOf("problem")]).toEqual(["Pa", "N", "", ""]);
        expect([210e9, 0.3, 1.2e-5, 0].map(numberText)).toEqual(["2.1e11", "0.3", "1.2e-5", "0"]);
        expect(itemSummary({ nodes: { x: 0 }, fix: "fixed" })).toBe("nodes {…} · fix fixed");
    });

    it("are all shown, and highlight their part of the mesh", () => {
        const onHighlight = vi.fn();
        const many = Array.from({ length: 60 }, (_, i) => ({ nodes: i, fx: 1000 + i }));
        const whole = { ...data, loads: many, rare: { deep: [{ er: "treasure" }] } };
        const props = {
            data: whole,
            summary: { nodes: 4, elements: 3, groups: { bar: { elements: 1, length: 1 } }, sets: { base: 2 } },
            problems: [{ level: "error" as const, path: "materials.wood", message: "nu is missing" }],
            selections: { "loads[0]": { nodes: [0, 1] }, "elementSets.bar": { elements: [2, 1] } },
            highlighted: null,
            onHighlight,
        };
        const { container } = render(
            <>
                <FemModelData {...props} />
                <ModelDataProvider {...props}>
                    <Groups summary={props.summary} />
                </ModelDataProvider>
            </>,
        );
        expect(screen.getByText("Problems: it cannot be calculated")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: /Show more|Loads/ }));
        // open everything there is
        for (let i = 0; i < 12; i++) {
            const closed = container.querySelectorAll<HTMLButtonElement>('button[aria-expanded="false"]');
            const more = screen.queryAllByRole("button", { name: /Show more/ });
            if (closed.length + more.length === 0) break;
            act(() => [...closed, ...more].forEach((b) => b.click()));
        }
        const text = container.textContent!;
        for (const word of ["Structural", "steel", "2.1e11 Pa", "wood", "1059 N", "rare", "deep", "er", "treasure", "nu is missing", "1 m"]) expect(text).toContain(word);
        onHighlight.mockClear();
        fireEvent.click(screen.getByRole("button", { name: /^bar/ }));
        expect(onHighlight).toHaveBeenCalledWith("elementSets.bar");
    });
});

describe("the files of a FEM model", () => {
    const file = (name: string, text = "x") => new File([text], name);

    it("are a .json, a .zip or the two of GiD", async () => {
        expect(await sourceOf([file("a.json")])).toHaveProperty("name", "a.json");
        expect(await sourceOf([file("tank-tree.xml"), file("tank.dat")])).toHaveProperty("name", "tank.zip");
        expect(await sourceOf([file("tank.dat")])).toContain("two files");
        expect(await sourceOf([file("tank.dat"), file("other-tree.xml")])).toContain("two files");
        expect(await sourceOf([file("a.txt")])).toContain("Choose");
    });

    it("have names that the platform takes", () => {
        expect(fileNameOf("Depósito nº 3.JSON")).toBe("Deposito_n_3.json");
        expect(fileNameOf(".json")).toBe("model.json");
        expect(modelNameOf("Depósito nº 3.zip", [])).toBe("Deposito_n_3");
        expect(modelNameOf("beam.json", ["beam", "beam_2"])).toBe("beam_3");
    });

    it("are joined without reading them", async () => {
        const join = async (a: string, b: string) => JSON.parse(await new Blob(joinModel(strToU8(a), strToU8(b)) as BlobPart[]).text());
        expect(await join('{"nodes":[[0,0]],"sets":{"a":{"x":0}}}', '{"loads":[{"p":1}]}')).toEqual({ nodes: [[0, 0]], sets: { a: { x: 0 } }, loads: [{ p: 1 }] });
        expect(await join('{"nodes":[]}', "{}")).toEqual({ nodes: [] });
    });
});
