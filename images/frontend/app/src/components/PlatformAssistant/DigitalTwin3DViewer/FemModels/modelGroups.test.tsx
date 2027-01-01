import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { Groups } from "./FemModelData";
import { ModelDataProvider } from "./modelValues";
import type { FemModelSummary } from "./femModelsApi";
import { Data, dofsAt, dofsOf, heldBy, holding, namesOf, optionalOf, unitIn } from "./modelEdit";
import { alsoWith, conditionsOf, groupsAt, groupsOf } from "./modelGroups";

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
        expect(alsoWith(data, "material", "Concrete", "properties[0]")).toEqual(["Base", "Beams"]);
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

    it("are changed in the tab", () => {
        let last: Data = data;
        const Tab = () => {
            const [now, setNow] = useState(data);
            last = now;
            return (
                <ModelDataProvider data={now} summary={summary} problems={[]} selections={{ "groups.Walls": {} }} highlighted={null} onHighlight={() => undefined} onChange={setNow}>
                    <Groups summary={summary} />
                </ModelDataProvider>
            );
        };
        render(<Tab />);
        fireEvent.click(screen.getByRole("button", { name: /^Walls/ }));
        expect(screen.getByText(/Also of Base, Beams/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: /^Properties/ }));
        const thickness = screen.getByLabelText("thickness (properties[0].thickness)");
        fireEvent.change(thickness, { target: { value: "25 cm" } });
        fireEvent.blur(thickness);
        expect((last.properties as Data[])[0]).toEqual({ elements: "Walls", material: "Concrete", thickness: 0.25 });
        expect(screen.queryByRole("button", { name: "Point loads" })).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Added masses" }));
        const form = screen.getByRole("form", { name: "Added masses of Walls" });
        expect(within(form).queryByLabelText("Group")).toBeNull();
        fireEvent.change(within(form).getByLabelText("m (kg/m²)"), { target: { value: "100" } });
        fireEvent.submit(form);
        expect(last.masses).toEqual([{ on: "Walls", mPerArea: 100 }]);
        fireEvent.click(screen.getByRole("button", { name: /^Walls/ }));
        fireEvent.click(screen.getByRole("button", { name: /^Top/ }));
        fireEvent.click(screen.getByRole("button", { name: /^Fix constraint ?nodes/ }));
        fireEvent.click(screen.getByLabelText("uz (supports[0].fix)"));
        expect((last.supports as Data[])[0].fix).toBe("pinned");
    });
});
