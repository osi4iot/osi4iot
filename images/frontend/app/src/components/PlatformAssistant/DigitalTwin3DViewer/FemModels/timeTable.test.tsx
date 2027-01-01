import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import ModelParameters from "./ModelParameters";
import { addKinds } from "./modelEdit";
import { changeParameter, fixValue, makeTableParameter, parametersOf, readRunValues, tablesOf } from "./modelParameters";
import { readTable, tableSummary, tableText, timesOf } from "./timeTable";

describe("a table in time", () => {
    it("is read from the columns of a spreadsheet and from JSON", () => {
        expect(readTable("Time (s)\tWind\n0\t0,5\n1,5\t-2\n")).toEqual({ t: [0, 1.5], v: [0.5, -2] });
        expect(readTable("0;1\n1;2")).toEqual({ t: [0, 1], v: [1, 2] });
        expect(readTable("0, 1\n1  2e3")).toEqual({ t: [0, 1], v: [1, 2000] });
        expect(readTable('{"dt": 0.5, "v": [1, 2, 3]}')).toEqual({ dt: 0.5, v: [1, 2, 3] });
    });

    it("says what is wrong", () => {
        expect(readTable("0 1\n0 2")).toMatch(/must grow/);
        expect(readTable("0 1\n1 two")).toMatch(/row 2/);
        expect(readTable("0 1")).toMatch(/two or more rows/);
        expect(readTable('{"v": [1]}')).toMatch(/JSON of a table/);
        expect(readTable("{t: 1")).toMatch(/not JSON/);
    });

    it("is written as it is read", () => {
        const table = { t: [0, 0.1, 2], v: [1, -2, 3] };
        expect(readTable(tableText(table))).toEqual(table);
        expect(timesOf({ dt: 0.1, v: [0, 1, 2, 3] })[3]).toBeCloseTo(0.3);
        expect(readTable(tableText({ dt: 0.1, v: [1, 2], after: 0 }))).toEqual({ dt: 0.1, v: [1, 2], after: 0 });
        expect(tableSummary(table)).toBe("3 values, from 0 to 2 s; between -2 and 3");
    });
});

describe("the tables of a FEM model", () => {
    const wave = { type: "table", t: [0, 1], v: [0, 5] };
    const data = { analysis: { type: "transient" }, functions: { "the wave": wave, step: { type: "step" } } };

    it("are parameters, and functions again", () => {
        expect(tablesOf(data)).toEqual(["the wave"]);
        const one = makeTableParameter(data, "the wave");
        expect(one.functions).toEqual({ "the wave": "{{param.the_wave}}", step: { type: "step" } });
        expect(parametersOf(one)).toEqual({ the_wave: { default: { t: [0, 1], v: [0, 5] } } });
        expect(tablesOf(one)).toEqual([]);
        expect(fixValue(one, "functions.the wave")).toEqual(data);
    });

    it("keep their limits in the data and in a calculation", () => {
        const one = makeTableParameter(data, "the wave");
        const limited = changeParameter(one, "the_wave", "max", "6") as Record<string, unknown>;
        expect(changeParameter(limited, "the_wave", "default", "0 0\n1 7")).toMatch(/greater than the maximum/);
        expect(changeParameter(limited, "the_wave", "max", "4")).toMatch(/greater than the maximum/);
        const of = parametersOf(limited);
        expect(readRunValues(of, { the_wave: "0 0\n2 3" })).toEqual({ values: { the_wave: { t: [0, 2], v: [0, 3] } }, count: 1 });
        expect(readRunValues(of, { the_wave: "0 0\n2 9" })).toMatch(/the_wave: greater than the maximum/);
        expect(readRunValues(of, { the_wave: "0 0" })).toMatch(/two or more rows/);
    });

    it("are changed in the tab", () => {
        const onChange = vi.fn();
        const { rerender } = render(<ModelParameters data={data} onChange={onChange} />);
        fireEvent.click(screen.getByRole("button", { name: "Make the table the wave a parameter" }));
        const one = onChange.mock.calls[0][0];
        rerender(<ModelParameters data={one} onChange={onChange} />);
        const field = screen.getByLabelText("By default of the_wave");
        fireEvent.change(field, { target: { value: "0\t0\n3\t8" } });
        expect(screen.getByRole("img", { name: /from 0 to 3 s/ })).toBeTruthy();
        fireEvent.blur(field);
        expect(parametersOf(onChange.mock.calls[1][0]).the_wave.default).toEqual({ t: [0, 3], v: [0, 8] });
    });

    it("are added, and the histories of an analysis in time", () => {
        const kinds = addKinds({ ...data, problem: "structural" }, { sets: ["tip"], groups: ["column"] }, 3);
        const table = kinds.find((k) => k.title === "Table in time")!;
        expect((table.make(data, { name: "gust", table: "0 1\n1 2" }) as any).functions.gust).toEqual({ type: "table", t: [0, 1], v: [1, 2] });
        expect(table.make(data, { name: "the wave", table: "0 1\n1 2" })).toMatch(/already/);
        const history = kinds.find((k) => k.title === "History of a displacement")!;
        const once = history.make(data, { nodes: "tip", field: "uz" }) as Record<string, unknown>;
        expect((history.make(once, { nodes: "tip", field: "ux" }) as any).output.history).toEqual([
            { nodes: "tip", fields: ["uz"] },
            { nodes: "tip", fields: ["ux"] },
        ]);
        expect(addKinds({ problem: "structural", analysis: { type: "static" } }, { sets: ["tip"], groups: [] }, 3).some((k) => k.section === "Output")).toBe(false);
    });
});
