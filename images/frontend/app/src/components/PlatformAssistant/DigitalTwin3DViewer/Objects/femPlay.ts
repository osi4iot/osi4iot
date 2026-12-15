// The combination of the states that the FEM model shows, and what plays it: the messages of the pipeline
// (femResultsModalValues, femResultsHistory of dtm2sim: docs/formato_resultados_fem.md, section 8) and the histories and
// sequences of a set of Parquet files. The same for a set (femSet.ts) and for the JSON of results, whose modes are the
// states: "state_1", "state_2"… when it does not name them.
import type { FemSimulationObjectState } from "../ViewerTools/ViewerUtils";
import type { FemAnimation } from "./femAnimation";
import type { FemResultData } from "./femDisplay";
import type { FemSet } from "./femSet";
import { FemContent, FemMessageHistory, FemMix, historyOfMessage, mixOfHistory, mixOfMessage, onSide } from "./femContent";
import { FemGiven, parameterText, variablesAt } from "./femParameters";

// An animation whose frames are coefficients of the states, not a list for each field: mixAt gives them
export interface FemMixAnimation extends FemAnimation {
    mixAt: (time: number) => FemMix;
    // of a variable: where the values come from at a value of it (the other variables, interpolated…), and the variables
    // that the bar may go along
    detailAt?: (time: number) => string;
    variable?: string;
    variables?: { name: string; label: string }[];
}

// Why the JSON of some results does not show all that the file says: its first combination has a response spectrum, which
// is only calculated from the Parquet files, and the rest of it is drawn. null: it does
export const withoutSpectrum = (data: any): string | null => {
    const { spectra, combinations, defaultCombination: name } = data?.set ? ({} as any) : (data?.metadata ?? {});
    if (!Array.isArray(spectra) || !name) return null;
    const factors = (Array.isArray(combinations) && combinations.find((c: any) => c?.name === name)?.factors) || { [name]: 1 };
    const spectrum = spectra.find((s: any) => factors[s?.name]);
    return spectrum ? `the response spectrum "${spectrum.name}" is calculated from the Parquet files of the results, which are not available: "${name}" is shown without it` : null;
};

// what the states of some results are; null: no results
export const femContentOf = (data: any): FemContent | null => {
    if (data?.set) return (data.set as FemSet).manifest;
    const fields = Object.values<any>(data?.meshResults?.[0]?.resultFields ?? {});
    if (fields.length === 0) return null;
    const n = Math.max(...fields.map((f) => f.numberOfModes ?? 0));
    const given = data.metadata?.states;
    const named = Array.isArray(given) && given.every((s: any) => Number.isInteger(s?.id) && s.id >= 1 && s.id <= n && typeof s.name === "string");
    const states = named && given.length > 0 ? [...given].sort((a, b) => a.id - b.id) : Array.from({ length: n }, (_, k) => ({ id: k + 1, name: `state_${k + 1}` }));
    return { states, histories: [], sequences: [], combinations: [] };
};

// The state of the meshes with other coefficients
export const withFemMix = (data: any, states: FemSimulationObjectState[], mix: FemMix): FemSimulationObjectState[] => {
    if (data?.set) return states.map((s) => ({ ...s, femMix: mix }));
    return states.map((s, m) => {
        const resultFieldModalValues: Record<string, number[]> = { ...s.resultFieldModalValues };
        for (const [field, values] of Object.entries<any>(data?.meshResults?.[m]?.resultFields ?? {})) {
            resultFieldModalValues[field] = Array.from({ length: values.numberOfModes }, (_, k) => mix.states.get(k + 1) ?? 0);
        }
        return { ...s, resultFieldModalValues };
    });
};

// The coefficients of a message, in any of its three forms; null: they are not of this model. Those of each field
// ([mesh][result][state]) are taken as they are with the JSON; a set has one for each state: that of the first field
export const femMixOfMessage = (data: any, values: unknown, parameters?: unknown): FemMix | null => {
    const content = femContentOf(data);
    if (!content) return null;
    if (data.set && (parameters !== undefined || (values && typeof values === "object" && !Array.isArray(values)))) {
        const mix = (data.set as FemSet).mixOfMessage(values, parameters);
        if (mix) return mix;
    }
    const mix = mixOfMessage(content, values);
    if (mix || !data.set || !Array.isArray(values)) return mix;
    for (const list of values.flat()) {
        const given = mixOfMessage(content, list);
        if (given) return given;
    }
    return null;
};

// its history
export const femHistoryOfMessage = (data: any, message: unknown): FemMessageHistory | null => {
    const content = femContentOf(data);
    return content ? historyOfMessage(content, message) : null;
};

const SECONDS = 8;

// A history of a message, played at once
export const historyAnimation = (h: FemMessageHistory): FemMixAnimation | null =>
    h.values.length < 2 || !(h.values[h.values.length - 1] > h.values[0])
        ? null
        : {
              kind: h.axis === "time" ? "transient" : "history",
              times: h.values,
              frames: [],
              duration: h.duration ?? SECONDS,
              loop: h.loop,
              units: h.units,
              autoplay: true,
              mixAt: (time) => mixOfHistory(h, time),
          };

// The values of one of the variables that what is shown depends on, with the others as they are. given is not changed
// until it is played. null: nothing moves with variables
const parameterAnimation = (set: FemSet, asked?: string): FemMixAnimation | null => {
    const moves = set.parametric();
    if (moves.length === 0) return null;
    const { manifest } = set;
    const content = manifest as FemContent;
    const base: FemGiven = { ...set.given, ...set.mixShown(set.given).place?.values };
    const variables = variablesAt(content, moves, base, set.axes.axisValues);
    if (variables.length === 0) return null;
    const sequence = moves.find((t) => t.sequence)?.sequence;
    const family = sequence?.families?.find((f) => f.grid && Object.keys(f.grid).length === variables.length && variables.every((v) => v.name in f.grid!));
    const wanted = [asked, sequence?.play, ...[...(family?.order ?? [])].reverse()];
    const chosen = wanted.map((name) => variables.find((v) => v.name === name)).find(Boolean) ?? variables[variables.length - 1];
    const at = (time: number): FemGiven => ({ ...base, [chosen.name]: time });
    const parameter = manifest.parameters?.find((p) => p.name === chosen.name);
    const { duration, loop } = moves[0].history ?? moves[0].sequence!;
    const others = Object.keys(base).filter((name) => name !== chosen.name);
    return {
        kind: "parameter",
        times: chosen.values,
        frames: [],
        duration: duration && duration > 0 ? duration : SECONDS,
        loop: loop === true,
        units: parameter?.units ?? "",
        rest: Math.min(Math.max(base[chosen.name], chosen.values[0]), chosen.values[chosen.values.length - 1]),
        variable: chosen.name,
        variables: variables.map(({ name }) => ({ name, label: manifest.parameters?.find((p) => p.name === name)?.label || name })),
        mixAt: (time) => {
            set.given = at(time);
            return set.mixShown(set.given);
        },
        detailAt: (time) => {
            const { place } = set.mixShown(at(time));
            const how = place?.kind === "interpolated" ? ["interpolated"] : place?.kind === "nearest" ? ["the nearest point calculated"] : [];
            return [...others.map((name) => parameterText(content, name, base[name])), ...how].join(" · ");
        },
    };
};

// What moves in a set: what its first combination has along an axis or with the variables (the one asked, if it is of
// them), or else its first history
export const setAnimation = (set: FemSet, variable?: string): FemMixAnimation | null => {
    const { combinations } = set.manifest;
    const histories = set.manifest.histories.filter((h) => !h.parameter);
    const shown = set.defaultCombination();
    let name = shown;
    let timed = set.timed(shown);
    const own = timed.length > 0;
    const parameters = own ? null : parameterAnimation(set, variable);
    if (parameters) return parameters;
    // a response spectrum has two ends, the smallest values and the largest: as those of an envelope
    if (!own && set.mix.spectrum) {
        const { mix } = set;
        const at = mix.spectrum!.side < 0 ? 0 : 1;
        return { kind: "cases", times: [0, 1], frames: [], labels: ["min", "max"], duration: 2, loop: true, rest: at, mixAt: (time) => onSide(mix, time < 0.5 ? -1 : 1) };
    }
    if (!own && histories.length > 0) {
        name = histories[0].name;
        timed = set.timed(name);
    }
    if (timed.length === 0) return null;
    // the axis of the longest one, when there are several
    const longest = timed.reduce((a, b) => ((set.axisOf(b).at(-1) ?? 0) > (set.axisOf(a).at(-1) ?? 0) ? b : a));
    const { axis, units, duration, loop } = longest.history ?? longest.sequence!;
    const values = set.axisOf(longest);
    if (values.length < 2) return null;
    const base = { frames: [], duration: duration && duration > 0 ? duration : SECONDS, loop: loop === true, units };
    const frame = combinations.find((c) => c.name === name)?.frame;
    // by frame: the cases have no values, and the load factors may go back
    const cases = axis === "case" || axis === "envelope";
    if (cases || axis === "loadFactor") {
        return {
            ...base,
            kind: cases ? "cases" : "path",
            times: values.map((_, i) => i),
            ...(cases ? { labels: set.stepLabels.slice(longest.sequence?.first ?? 0, (longest.sequence?.last ?? 0) + 1) } : { loads: values }),
            ...(frame !== undefined ? { rest: frame } : {}),
            mixAt: (time) => set.mixAt(name, { frame: time }),
        };
    }
    if (!(values[values.length - 1] > values[0])) return null;
    return {
        ...base,
        kind: axis === "time" ? "transient" : "history",
        times: values,
        ...(frame !== undefined && values[frame] !== undefined ? { rest: values[frame] } : {}),
        mixAt: (time) => set.mixAt(name, { value: time }),
    };
};

// the coefficients of a mix, scaled (the steps too: a single state shown from 0 to its size)
export const scaledMix = (mix: FemMix, factor: number): FemMix => ({
    ...mix,
    ...(mix.spectrum ? { spectrum: { ...mix.spectrum, factor: mix.spectrum.factor * Math.abs(factor) } } : {}),
    states: new Map([...mix.states].map(([id, f]) => [id, f * factor])),
    steps: new Map([...mix.steps].map(([step, f]) => [step, f * factor])),
});

// The results needed to draw what is shown: the result of each mesh, and the displacements if it is deformed
export const neededResults = (data: FemResultData, results: string[], deformed: boolean): string[] => [
    ...new Set([...results.filter((r) => data.metadata.resultFields.some((f) => f.resultName === r)), ...(deformed ? data.metadata.deformationFields ?? [] : [])]),
];

// The colour scales of the results of a set whose file does not give them: they take in the values drawn, so that the
// combinations of the pipeline, which the file does not know, do not go out of them. The same object when nothing changes
export type FemScales = Record<string, [number, number]>;
export const widerScales = (data: any, scales: FemScales, result: string, low: number, high: number): FemScales => {
    const set: FemSet | undefined = data?.set;
    if (!set || set.hasScale(result) || !Number.isFinite(low) || !Number.isFinite(high)) return scales;
    const field = (data as FemResultData).metadata.resultFields.find((f) => f.resultName === result);
    if (!field) return scales;
    const [min, max] = scales[result] ?? [field.minValue, field.maxValue];
    // (0, 0: the file does not say anything of it)
    const known = min !== 0 || max !== 0;
    const next: [number, number] = known ? [Math.min(min, low), Math.max(max, high)] : [low, high];
    return next[0] === min && next[1] === max ? scales : { ...scales, [result]: next };
};
export const withScales = (data: any, scales: FemScales): any => ({
    metadata: {
        resultFields: (data?.metadata?.resultFields ?? []).map((f: { resultName: string }) => {
            const scale = scales[f.resultName];
            return scale ? { ...f, minValue: scale[0], maxValue: scale[1] } : f;
        }),
    },
});
