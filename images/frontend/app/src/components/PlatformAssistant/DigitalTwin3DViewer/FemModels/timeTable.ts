// A table in time of a FEM model: { t: [0, 1, …], v: [...] }, or { dt: 0.1, v: [...] } with even steps. It is written as two
// columns, as they are copied from a spreadsheet, or as its JSON.
import { numberText } from "./modelData";

export interface TimeTable {
    t?: number[];
    dt?: number;
    v: number[];
    after?: number;
}

const MAX_ROWS = 200_000;

export const asTable = (value: unknown): TimeTable | null => {
    const { t, dt, v, after } = (typeof value === "object" && value !== null && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
    const numbers = (list: unknown): list is number[] => Array.isArray(list) && list.every((x) => typeof x === "number" && Number.isFinite(x));
    if (!numbers(v) || v.length < 2 || (typeof dt === "number" ? dt <= 0 : !numbers(t) || t.length !== v.length)) return null;
    return { ...(typeof dt === "number" ? { dt } : { t: t as number[] }), v, ...(typeof after === "number" ? { after } : {}) };
};

// The table that is written, or what is wrong. The first row may be the titles of the columns. With tabs or semicolons
// between the columns a number may have a decimal comma
export const readTable = (text: string): TimeTable | string => {
    const given = text.trim();
    if (given.startsWith("{")) {
        try {
            const table = asTable(JSON.parse(given));
            return table ? (table.t ? increasing(table) : table) : "The JSON of a table is {\"t\": [0, 1], \"v\": [0, 5]}, or {\"dt\": 0.1, \"v\": [0, 5]}";
        } catch {
            return "The table is not JSON, nor two columns of numbers: the time and the value";
        }
    }
    const rows = given.split(/\r?\n/).filter((row) => row.trim() !== "");
    if (rows.length > MAX_ROWS) return `A table has at most ${MAX_ROWS} rows`;
    const t: number[] = [];
    const v: number[] = [];
    for (const [i, row] of rows.entries()) {
        const separated = /[\t;]/.test(row);
        const cells = row
            .trim()
            .split(separated ? /\s*[\t;]\s*/ : /\s*,\s*|\s+/)
            .filter((cell) => cell !== "")
            .map((cell) => Number(separated ? cell.replace(",", ".") : cell));
        if (cells.length !== 2 || cells.some((cell) => !Number.isFinite(cell))) {
            if (i === 0 && !/^[\d.+-]/.test(row.trim())) continue; // the titles
            return `The row ${i + 1} must have two numbers: the time (s) and the value`;
        }
        t.push(cells[0]);
        v.push(cells[1]);
    }
    return v.length < 2 ? "Write two or more rows: the time (s) and the value" : increasing({ t, v });
};

const increasing = (table: TimeTable): TimeTable | string => {
    const i = table.t!.findIndex((x, k) => k > 0 && x <= table.t![k - 1]);
    return i < 0 ? table : `The time must grow: ${table.t![i]} comes after ${table.t![i - 1]}`;
};

export const timesOf = (table: TimeTable): number[] => table.t ?? table.v.map((_, i) => i * (table.dt ?? 1));

export const tableText = (table: TimeTable): string => {
    if (table.after !== undefined) return JSON.stringify(table);
    return timesOf(table)
        .map((t, i) => `${Number(t.toPrecision(12))}\t${table.v[i]}`)
        .join("\n");
};

export const tableSummary = (table: TimeTable): string => {
    const t = timesOf(table);
    const least = table.v.reduce((a, b) => Math.min(a, b));
    const most = table.v.reduce((a, b) => Math.max(a, b));
    return `${table.v.length} values, from ${numberText(t[0])} to ${numberText(t[t.length - 1])} s; between ${numberText(least)} and ${numberText(most)}`;
};
