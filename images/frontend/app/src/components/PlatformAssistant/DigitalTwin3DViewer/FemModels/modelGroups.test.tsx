import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import FemModelData from "./FemModelData";
import type { FemModelSummary } from "./femModelsApi";
import { Data, addKindsOf, heldBy, holding, namesOf, unitIn } from "./modelEdit";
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
        expect(of("Ground")).toEqual(["Elastic support springs[0]", "Contact, slave contacts[0]"]);
        expect(of("Top")).toEqual(["Support supports[0]", "Contact, master contacts[0]"]);
        expect(of("all")).toEqual(["Own weight loads[2]"]);
        expect(alsoWith(data, "material", "Concrete", "properties[0]")).toEqual(["Base", "Beams"]);
        expect([groupsAt(data, "loads[3].hydrostatic.gamma"), groupsAt(data, "materials.Concrete"), groupsAt(data, "loads[2]")]).toEqual(["Walls, Base", "", ""]);
    });

    it("say the units of what they are given", () => {
        const names = namesOf(summary);
        expect(["springs[0].k.uz", "loads[0].qx", "loads[1].qz", "properties[0].thickness"].map((path) => unitIn(data, path, names))).toEqual(["N/m³", "Pa", "N/m", "m"]);
        expect(unitIn({ springs: [{ nodes: 1, k: { uz: 1 } }] }, "springs[0].k.uz")).toBe("N/m");
    });

    it("take what can act on them", () => {
        const titles = (name: string) => addKindsOf(data, namesOf(summary), 3, name).map((k) => k.title);
        expect(titles("Top")).toEqual(expect.arrayContaining(["Support", "Force on nodes"]));
        expect(titles("Top")).not.toContain("Assignment");
        const ground = addKindsOf(data, namesOf(summary), 3, "Ground").find((k) => k.title === "Elastic ground")!;
        expect((ground.make(data, { per: "area", axis: "x", k: "5 MN/m³" }) as Data).springs).toHaveLength(2);
        expect(((ground.make(data, { per: "area", axis: "x", k: "5 MN/m³" }) as Data).springs as unknown[])[1]).toEqual({ on: "Ground", per: "area", k: { ux: 5e6 } });
    });

    it("hold degrees of freedom", () => {
        expect([heldBy("pinned", 3), heldBy("rollerX", 3), heldBy({ ux: 0.1 }, 3)]).toEqual([["ux", "uy", "uz"], null, null]);
        expect([holding(["uz", "ux"], 3), holding(["rz", "uy", "ux"], 2), holding(["uy", "ux"], 2)]).toEqual([["ux", "uz"], "fixed", "pinned"]);
    });

    it("are changed in the tab", () => {
        let last: Data = data;
        const Tab = () => {
            const [now, setNow] = useState(data);
            last = now;
            return <FemModelData data={now} summary={summary} problems={[]} selections={{ "groups.Walls": {} }} highlighted={null} onHighlight={() => undefined} onChange={setNow} />;
        };
        render(<Tab />);
        fireEvent.click(screen.getByRole("button", { name: /^Walls/ }));
        expect(screen.getByText(/Also of Base, Beams/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: /^Properties/ }));
        const thickness = screen.getByLabelText("thickness (properties[0].thickness)");
        fireEvent.change(thickness, { target: { value: "25 cm" } });
        fireEvent.blur(thickness);
        expect((last.properties as Data[])[0]).toEqual({ elements: "Walls", material: "Concrete", thickness: 0.25 });
        fireEvent.click(screen.getByRole("button", { name: "Added mass" }));
        const form = screen.getByRole("form", { name: "Add to Walls: Added mass" });
        expect(within(form).queryByLabelText("On")).toBeNull();
        fireEvent.submit(form);
        expect(last.masses).toEqual([{ on: "Walls", mPerArea: 100 }]);
        fireEvent.click(screen.getByRole("button", { name: /^Walls/ }));
        fireEvent.click(screen.getByRole("button", { name: /^Top/ }));
        fireEvent.click(screen.getByRole("button", { name: /^Support ?nodes/ }));
        fireEvent.click(screen.getByLabelText("uz (supports[0].fix)"));
        expect((last.supports as Data[])[0].fix).toBe("pinned");
    });
});
