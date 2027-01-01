import { describe, expect, it } from "vitest";
import { readValue } from "./modelEdit";
import { changeParameter, fixValue, makeParameter, parametersOf, placesOf, readRunValues, removeParameter, renameParameter, valuesText } from "./modelParameters";

const data = {
    materials: { "steel S275": { E: 2.1e11 } },
    loads: [
        { elements: "roof", qz: -1000, case: "wind" },
        { elements: "wall", qz: -500 },
    ],
};

describe("the parameters of a FEM model", () => {
    it("makes one of a number, with its unit and a name", () => {
        const one = makeParameter(data, "loads[0].qz");
        expect(one.loads).toEqual([{ elements: "roof", qz: "{{param.wind_qz}}", case: "wind" }, data.loads[1]]);
        expect(parametersOf(one)).toEqual({ wind_qz: { unit: "N/m", default: -1000 } });
        const two = makeParameter(one, "materials.steel S275.E");
        expect(Object.keys(parametersOf(two))).toEqual(["wind_qz", "steel_S275_E"]);
        expect(placesOf(two, "wind_qz")).toEqual(["loads[0].qz"]);
        // and back
        expect(fixValue(one, "loads[0].qz")).toEqual(data);
        expect(removeParameter(one, "wind_qz")).toEqual(data);
    });

    it("keeps one that another value has", () => {
        const one = makeParameter(data, "loads[0].qz");
        const both = { ...one, loads: [(one.loads as unknown[])[0], { elements: "wall", qz: "{{ param.wind_qz }}" }] };
        const left = fixValue(both, "loads[0].qz");
        expect(parametersOf(left)).toHaveProperty("wind_qz");
        expect(placesOf(left, "wind_qz")).toEqual(["loads[1].qz"]);
    });

    it("renames it and changes its limits", () => {
        const one = makeParameter(data, "loads[0].qz");
        const named = renameParameter(one, "wind_qz", "wind") as Record<string, unknown>;
        expect(placesOf(named, "wind")).toEqual(["loads[0].qz"]);
        expect(renameParameter(one, "wind_qz", "my wind")).toMatch(/letters/);
        const limited = changeParameter(named, "wind", "min", "-2 kN/m") as Record<string, unknown>;
        expect(parametersOf(limited).wind.min).toBe(-2000);
        expect(changeParameter(limited, "wind", "default", "-3000")).toMatch(/less than the minimum/);
        expect(parametersOf(changeParameter(limited, "wind", "min", "") as Record<string, unknown>).wind).not.toHaveProperty("min");
    });

    it("may be written in a field of a number", () => {
        expect(readValue("{{param.q}}", 3, "N")).toEqual({ value: "{{param.q}}" });
        expect(readValue("1, {{param.q}}", [1, 2], "")).toEqual({ value: [1, "{{param.q}}"] });
        expect(readValue("1, 5", [1, "{{param.q}}"], "")).toEqual({ value: [1, 5] });
    });

    it("reads the values of a calculation", () => {
        const of = { wind: { unit: "N", default: 1, min: 0, max: 5000 }, wave: { default: { dt: 1, v: [0, 1] } } };
        expect(readRunValues(of, { wind: "2 kN" })).toEqual({ values: { wind: 2000 }, count: 1 });
        expect(readRunValues(of, { wind: "1, 2, 2, 3" })).toEqual({ values: { wind: [1, 2, 3] }, count: 3 });
        expect(readRunValues(of, { wind: " " })).toEqual({ values: {}, count: 1 });
        expect(readRunValues(of, { wind: "9000" })).toMatch(/greater than the maximum/);
        expect(readRunValues(of, { wind: "a lot" })).toMatch(/write a number/);
        expect(valuesText({ wind: 3, wave: { table: 2 } }, of)).toBe("wind 3 N · wave a table of 2 values");
    });
});
