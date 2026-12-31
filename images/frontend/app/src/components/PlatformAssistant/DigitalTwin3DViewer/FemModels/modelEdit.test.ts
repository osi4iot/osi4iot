import { describe, expect, it } from "vitest";
import { addKinds, addTo, choicesOf, Data, differencesOf, optionalOf, readQuantity, readValue, removeAt, setAt, stepsOf, valueAt } from "./modelEdit";

const data: Data = {
    problem: "structural",
    materials: { steel: { E: 2.1e11 }, "S 0.5": { E: 1 }, S: { "x[0]": 3 } },
    supports: [{ nodes: "base", fix: "fixed" }],
    loads: [{ elements: "roof", p: 1000, case: "Snow" }, { gravity: [0, 0, -9.81], case: "G" }],
};
const names = { sets: ["base"], groups: ["roof"] };

describe("the paths of the data", () => {
    it("are read with the names there are", () => {
        expect(stepsOf(data, "loads[1].gravity[2]")).toEqual(["loads", 1, "gravity", 2]);
        expect(stepsOf(data, "materials.S 0.5.E")).toEqual(["materials", "S 0.5", "E"]);
        expect(stepsOf(data, "materials.S.x[0]")).toEqual(["materials", "S", "x[0]"]);
        expect(stepsOf(data, "materials.other.E")).toBeNull();
    });

    it("change a copy", () => {
        const text = JSON.stringify(data);
        const thicker = setAt(data, "loads[0].p", 2000);
        expect(valueAt(thicker, "loads[0].p")).toBe(2000);
        expect((thicker.loads as unknown[])[1]).toBe((data.loads as unknown[])[1]);
        expect(valueAt(removeAt(data, "loads[0]"), "loads")).toHaveLength(1);
        expect(removeAt(data, "materials.steel").materials).not.toHaveProperty("steel");
        expect(addTo(data, "springs", { k: 1 }).springs).toEqual([{ k: 1 }]);
        expect(valueAt(addTo(data, "materials.steel", 0.3, "nu"), "materials.steel.nu")).toBe(0.3);
        expect(setAt(data, "loads[7].p", 1)).toBe(data);
        expect(JSON.stringify(data)).toBe(text);
    });
});

describe("the values", () => {
    it("have units of their magnitude", () => {
        expect([readQuantity("210 GPa", "Pa"), readQuantity("0.3mm", "m"), readQuantity("-1.5e3", "N"), readQuantity("2 cm4", "m⁴"), readQuantity("5 kN/m2", "Pa")]).toEqual([2.1e11, 0.0003, -1500, 2e-8, 5000]);
        expect([readQuantity("3 kg", "Pa"), readQuantity("0,3", "m"), readQuantity("", "m"), readQuantity("1 mm", ""), readQuantity("1e999", "")]).toEqual([null, null, null, null, null]);
    });

    it("keep the type they had", () => {
        expect(readValue("20 mm", 0.01, "m")).toEqual({ value: 0.02 });
        expect(readValue("0, 0, -9.81", [0, 0, 1], "")).toEqual({ value: [0, 0, -9.81] });
        expect(readValue("ux, uy", ["ux"], "")).toEqual({ value: ["ux", "uy"] });
        expect(readValue("0, x", [0, 0], "")).toHaveProperty("error");
        expect(readValue("thick", 0.01, "m")).toHaveProperty("error");
        expect(readValue(" roof ", "wall", "")).toEqual({ value: "roof" });
    });

    it("are chosen among what the model has", () => {
        expect(choicesOf(data, "loads[0].elements", names)).toEqual({ options: ["all", "roof"], free: false });
        expect(choicesOf(data, "supports[0].fix", names)?.options).toContain("pinned");
        expect(choicesOf(data, "loads[0].case", names)).toEqual({ options: ["Snow", "G"], free: true });
        expect(choicesOf(data, "problem", names)?.options).toContain("thermal");
        expect(Object.keys(optionalOf(data, "materials.steel"))).toContain("rho");
        expect(Object.keys(optionalOf(data, "materials.steel"))).not.toContain("E");
        expect(Object.keys(optionalOf(data, "loads[0]", 2))).not.toContain("fz");
        expect(optionalOf(data, "loads")).toEqual({});
    });
});

describe("what is added with a form", () => {
    const add = (title: string, values: Record<string, string>, to = data) => addKinds(to, names, 3).find((k) => k.title === title)!.make(to, values);

    it("is in the words of go.fem", () => {
        expect((add("Pressure on shells", { elements: "roof", p: "2 kPa", case: "Wind" }) as Data).loads).toHaveLength(3);
        expect(valueAt(add("Pressure on shells", { elements: "roof", p: "2 kPa", case: "Wind" }) as Data, "loads[2]")).toEqual({ elements: "roof", p: 2000, case: "Wind" });
        expect((add("Steel profile", { name: "beam", profile: "IPE 200" }) as Data).sections).toEqual({ beam: { shape: { profile: "IPE 200" } } });
        expect((add("Own weight", { elements: "all", case: "" }) as Data).loads).toContainEqual({ gravity: [0, 0, -9.81] });
        expect((add("Combination", { name: "all" }) as Data).combinations).toEqual([{ name: "all", factors: { Snow: 1, G: 1 } }]);
    });

    it("says what is wrong", () => {
        expect(add("Usual material", { name: "steel", usual: "S275" })).toContain("already");
        expect(add("Usual material", { name: "a.b", usual: "S275" })).toContain("name");
        expect(add("Pressure on shells", { elements: "roof", p: "a lot", case: "" })).toContain("kPa");
    });

    it("does not leave the other elements without their material", () => {
        const plain = { problem: "structural", materials: { m: "S275" }, sections: { s: { t: 0.01 } } };
        expect((add("Assignment", { elements: "roof", material: "m", section: "" }, plain) as Data).properties).toEqual([
            { elements: "all", material: "m", section: "s" },
            { elements: "roof", material: "m" },
        ]);
    });
});

describe("the differences between two versions", () => {
    it("are of each value", () => {
        expect(differencesOf(data, setAt(data, "materials.steel.E", 2e11))).toEqual([{ path: "materials.steel.E", before: 2.1e11, after: 2e11 }]);
        expect(differencesOf(data, setAt(data, "loads[1].gravity", [0, 0, -9.8]))).toEqual([{ path: "loads[1].gravity", before: [0, 0, -9.81], after: [0, 0, -9.8] }]);
        expect(differencesOf(data, { ...data })).toEqual([]);
    });

    it("tell a load taken away from the middle", () => {
        const three = addTo(data, "loads", { nodes: "base", fx: 1 });
        expect(differencesOf(three, removeAt(three, "loads[1]"))).toEqual([{ path: "loads[1]", before: { gravity: [0, 0, -9.81], case: "G" } }]);
        expect(differencesOf(data, three)).toEqual([{ path: "loads[2]", after: { nodes: "base", fx: 1 } }]);
        expect(differencesOf(data, addTo(data, "springs", 1)).map((d) => d.path)).toEqual(["springs"]);
    });
});
