import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import FemModelData, { Groups } from "./FemModelData";
import { ModelDataProvider } from "./modelValues";
import type { FemModelSummary } from "./femModelsApi";
import { Data, dofsAt, dofsOf, heldBy, holding, namesOf, optionalOf, unitIn } from "./modelEdit";
import { conditionsOf, groupsAt, groupsOf } from "./modelGroups";

// a tank of GiD: its walls and its base are shells, the ground is under faces and the top is of nodes
const summary: FemModelSummary = {
    dim: 3,
    modelGroups: {
        Walls: { elements: 40, area: 80, nodes: 50 },
        Base: { elements: 10, area: 20, nodes: 15 },
        Ground: { elements: 0, faces: 10, area: 20, nodes: 15 },
        Beams: { elements: 4, length: 12, nodes: 8 },
        Top: { elements: 0, nodes: 8 },
    },
};
const data: Data = {
    problem: "structural",
    materials: { Concrete: "C30/37" },
    sections: { "IPE 200": { shape: { profile: "IPE 200" } } },
    properties: [
        { elements: "Walls", material: "Concrete", thickness: 0.2 },
        { elements: "Base", material: "Concrete", thickness: 0.3 },
        { elements: "Beams", material: "Concrete", section: "IPE 200" },
    ],
    springs: [{ on: "Ground", per: "area", k: { uz: 5e7 }, unilateral: { uz: "+" } }],
    supports: [{ nodes: "Top", fix: ["ux", "uy"] }],
    loads: [
        { elements: "Walls", qx: 100 },
        { elements: "Beams", qz: -10 },
        { gravity: [0, 0, -9.81] },
        { elements: ["Walls", "Base"], hydrostatic: { gamma: 9810 } },
    ],
    contacts: [{ slave: { boundary: "Ground" }, master: { boundary: "Top" } }],
    analysis: { type: "static", imperfection: { elements: "Walls", mode: 1 } },
};

describe("the groups of a FEM model", () => {
    it("are its groups and its sets, those of the same name together", () => {
        expect(groupsOf({ ...summary, groups: { Walls: { elements: 40 }, slab: { elements: 2 } }, sets: { slab: 9 } }).map((g) => [g.name, g.path, g.nodes, g.elements])).toEqual([
            ["Walls", "groups.Walls", 50, 40],
            ["Base", "groups.Base", 15, 10],
            ["Ground", "groups.Ground", 15, 0],
            ["Beams", "groups.Beams", 8, 4],
            ["Top", "groups.Top", 8, 0],
            ["slab", "elementSets.slab", 9, 2],
        ]);
    });

    it("have everything that names them", () => {
        const of = (name: string) => conditionsOf(data, name).map((x) => `${x.title} ${x.path}`);
        expect(of("Walls")).toEqual(["Properties properties[0]", "Distributed load loads[0]", "Hydrostatic pressure loads[3]", "Imperfection analysis.imperfection"]);
        expect(of("Ground")).toEqual(["Elastic constraint springs[0]", "Contact, slave contacts[0]"]);
        expect(of("Top")).toEqual(["Fix constraint supports[0]", "Contact, master contacts[0]"]);
        expect(of("all")).toEqual(["Self weight loads[2]"]);
        expect([groupsAt(data, "loads[3].hydrostatic.gamma"), groupsAt(data, "materials.Concrete"), groupsAt(data, "loads[2]")]).toEqual(["Walls, Base", "", ""]);
    });

    it("say the units of what they are given", () => {
        const names = namesOf(summary);
        expect(["springs[0].k.uz", "loads[0].qx", "loads[1].qz", "properties[0].thickness"].map((path) => unitIn(data, path, names))).toEqual(["N/m³", "Pa", "N/m", "m"]);
        expect(unitIn({ springs: [{ nodes: 1, k: { uz: 1 } }] }, "springs[0].k.uz")).toBe("N/m");
    });

    it("hold degrees of freedom", () => {
        const [solid, frame] = [["ux", "uy", "uz"], ["ux", "uy", "rz"]];
        expect([heldBy("pinned", dofsOf(3)), heldBy("rollerX", solid), heldBy({ ux: 0.1 }, solid)]).toEqual([["ux", "uy", "uz"], null, null]);
        expect([holding(["uz", "ux"], solid), holding(["rz", "uy", "ux"], frame), holding(["uy", "ux"], frame)]).toEqual([["ux", "uz"], "fixed", "pinned"]);
        // the nodes of a solid do not turn: they are not held so, and what was there wrong goes away
        expect(heldBy("fixed", solid)).toEqual(solid);
        expect(holding(["uy", "uz", "rx", "ry"], solid)).toEqual(["uy", "uz"]);
    });

    it("have the degrees of freedom of their nodes", () => {
        const held = { supports: [{ nodes: "Base", fix: "fixed" }, { nodes: ["Base", "Wall"], fix: "fixed" }, { nodes: [1, 2], fix: "fixed" }] };
        const s = { dim: 3, dofs: dofsOf(3), modelGroups: { Base: { nodes: 9, dofs: ["ux", "uy", "uz"] }, Wall: { nodes: 9, dofs: dofsOf(3) } } };
        const at = (n: number, summary: object) => dofsAt(held, `supports[${n}].fix`, namesOf(summary), 3).length;
        expect([at(0, s), at(1, s), at(2, s)]).toEqual([3, 6, 6]);
        // of a version that was prepared before they were told: by its elements
        expect([at(0, { dim: 3, types: { TETRA10: 5 } }), at(0, { dim: 3, types: { TETRA10: 5, SHELL3D: 1 } })]).toEqual([3, 6]);
        expect(optionalOf(held, "supports[0]", 3, ["ux", "uy", "uz"])).not.toContain("rx");
    });

    it("say what they are given, which is changed in the tab Data", () => {
        render(
            <ModelDataProvider data={data} summary={summary} problems={[]} selections={{ "groups.Walls": {} }} highlighted={null} onHighlight={() => undefined} onChange={vi.fn()}>
                <Groups summary={summary} />
            </ModelDataProvider>,
        );
        fireEvent.click(screen.getByRole("button", { name: /^Walls/ }));
        expect(screen.getByText("Properties")).toBeInTheDocument();
        expect(screen.queryByRole("textbox")).toBeNull();
        expect(screen.queryByRole("button", { name: /Added masses|Properties$/ })).toBeNull();
    });
});

describe("a datum of the tree", () => {
    it("is closed and no longer highlighted with Ok and Cancel, and keeps its parameters", () => {
        let last: Data = {};
        const Tab = () => {
            const [now, setNow] = useState<Data>({ problem: "structural", loads: [{ boundary: "Top", qz: -8000 }] });
            const [on, setOn] = useState<string | null>(null);
            last = now;
            return (
                <>
                    <output>{on ?? "nothing"}</output>
                    <FemModelData data={now} summary={{ dim: 3, types: { TETRA4: 5 }, modelGroups: { Top: { elements: 0, faces: 2, nodes: 4 } } }} problems={[]} selections={{ "loads[0]": {} }} highlighted={on} onHighlight={setOn} onChange={setNow} />
                </>
            );
        };
        render(<Tab />);
        fireEvent.click(screen.getByRole("button", { name: /^Loads/ }));
        fireEvent.click(screen.getByRole("button", { name: /^Pressures on solids/ }));
        const open = () => {
            fireEvent.click(screen.getByRole("button", { name: /^Top/ }));
            expect(screen.getByRole("status")).toHaveTextContent("loads[0]");
            return within(screen.getByRole("form"));
        };
        const closed = () => {
            expect(screen.queryByRole("form")).toBeNull();
            expect(screen.getByRole("status")).toHaveTextContent("nothing");
        };
        fireEvent.click(open().getByRole("button", { name: "Cancel" }));
        closed();
        const form = open();
        fireEvent.change(form.getByLabelText("qz (Pa)"), { target: { value: "-9000" } });
        fireEvent.click(form.getByRole("button", { name: "Ok" }));
        closed();
        expect(last.loads).toEqual([{ boundary: "Top", qz: -9000 }]);
        // one of its values as a parameter, which is made with Ok
        const made = open();
        fireEvent.click(made.getByRole("button", { name: "Make it a parameter (qz (Pa))" }));
        expect(made.getByLabelText("qz (Pa)")).toHaveValue("{{param.qz}}");
        expect(made.getByText(/^Parameter qz: -9000 Pa by default/)).toBeInTheDocument();
        expect(last.parameters).toBeUndefined();
        // a fixed value again, and a parameter with the same name
        fireEvent.click(made.getByRole("button", { name: "A fixed value (qz (Pa))" }));
        expect(made.getByLabelText("qz (Pa)")).toHaveValue("-9000");
        fireEvent.change(made.getByLabelText("qz (Pa)"), { target: { value: "much" } });
        expect(made.getByRole("button", { name: "Make it a parameter (qz (Pa))" })).toBeDisabled();
        fireEvent.change(made.getByLabelText("qz (Pa)"), { target: { value: "-9.5 kPa" } });
        fireEvent.click(made.getByRole("button", { name: "Make it a parameter (qz (Pa))" }));
        fireEvent.click(made.getByRole("button", { name: "Ok" }));
        closed();
        expect(last).toMatchObject({ loads: [{ boundary: "Top", qz: "{{param.qz}}" }], parameters: { qz: { unit: "Pa", default: -9500 } } });
        // and without it there is no parameter left
        const again = open();
        fireEvent.click(again.getByRole("button", { name: "A fixed value (qz (Pa))" }));
        fireEvent.click(again.getByRole("button", { name: "Ok" }));
        closed();
        expect(last).toEqual({ problem: "structural", loads: [{ boundary: "Top", qz: -9500 }] });
        // what is calculated from what is written cannot be one
        fireEvent.click(screen.getByRole("button", { name: /^Gravity/ }));
        const gravity = within(screen.getByRole("form"));
        expect(gravity.getByLabelText("gz (m/s²)")).toHaveValue("-9.81");
        expect(gravity.queryByRole("button", { name: /Make it a parameter/ })).toBeNull();
    });
});
