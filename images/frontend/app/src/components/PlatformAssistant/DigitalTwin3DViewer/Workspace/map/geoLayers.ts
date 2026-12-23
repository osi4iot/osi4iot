// The field and vectors layers of a Map panel and the time they show: the times of their sets in one bar, which
// follows the clock (live) or stays where it is put; the values of each layer at that time, read as needed.
import { useEffect, useMemo, useState } from "react";
import type { FeatureCollection } from "geojson";
import { MapGeoLayer, MapOptions, MapTimeFollow, floodAsField } from "./mapPanel";
import { GeoGrid, GeoSetAccess, GeoVariable, coversTime, liveIndex, nearestTime, rangeOf, readGeoTime, timelineOf, variableOf } from "./geoSets";
import { EMPTY_IMAGE, contourLines, fieldImageUrl, niceLevels } from "./geoField";
import type { FieldShown } from "./mapOverlays";

const NO_FEATURES: FeatureCollection = { type: "FeatureCollection", features: [] };

// what a geo layer has now
export interface GeoLayerState {
    layer: MapGeoLayer;
    access: GeoSetAccess;
    variable: GeoVariable;
    // the time of its set shown
    time: number;
    // the values: a scalar, or u and v of a vector
    values?: Float32Array[];
    // the scale of a field
    range?: [number, number];
    // a field: its picture and isolines
    shown?: FieldShown;
    // its set has no values at the time of the bar: nothing is drawn
    outside?: boolean;
    error?: string;
}

// the geo layers whose set and variable are there (a flood layer: the field it draws)
export const geoLayersOf = (options: MapOptions, sets: GeoSetAccess[]): { layer: MapGeoLayer; access: GeoSetAccess; variable: GeoVariable }[] =>
    options.layers.flatMap((shown) => {
        const layer = shown.type === "flood" ? floodAsField(shown) : shown;
        if (layer.type !== "field" && layer.type !== "vectors") return [];
        const access = sets.find((s) => s.manifest.name === layer.set);
        const variable = access ? variableOf(access.manifest, layer.variable) : undefined;
        if (!access || !variable || (layer.type === "vectors" && variable.kind !== "vector")) return [];
        return [{ layer, access, variable }];
    });

// the magnitude of a vector field (the speed), or the scalar itself
export const magnitude = (values: Float32Array[]): Float32Array => {
    if (values.length === 1) return values[0];
    const [u, v] = values;
    return Float32Array.from(u, (x, k) => Math.hypot(x, v[k]));
};

// the values drawn: a flood's shallow water is not
export const drawnValues = (values: Float32Array[], layer: MapGeoLayer): Float32Array => {
    const field = magnitude(values);
    if (layer.type !== "field" || layer.below === undefined) return field;
    const below = layer.below;
    return Float32Array.from(field, (v) => (v < below ? NaN : v));
};

export const fieldShown = (grid: GeoGrid, values: Float32Array[], layer: MapGeoLayer, range: [number, number]): FieldShown => {
    const field = drawnValues(values, layer);
    const contours: FeatureCollection =
        layer.type === "field" && layer.contours
            ? contourLines(grid, field, niceLevels(range[0], range[1], layer.contourLevels ?? 10), layer.units)
            : { type: "FeatureCollection", features: [] };
    return {
        corners: [],
        image: layer.type === "field" ? (fieldImageUrl(grid, field, range, layer.colormap) ?? EMPTY_IMAGE) : EMPTY_IMAGE,
        contours,
    };
};

export const scaleOf = (layer: MapGeoLayer, access: GeoSetAccess, variable: GeoVariable): [number, number] => {
    if (layer.type === "field" && layer.min !== undefined && layer.max !== undefined) return [layer.min, layer.max];
    const range = rangeOf(access.manifest, variable) ?? [0, 1];
    return range[1] > range[0] ? range : [range[0], range[0] + 1];
};

export interface GeoTime {
    timeline: number[];
    index: number;
    follow: MapTimeFollow;
    playing: boolean;
    loop: boolean;
    setLoop: (loop: boolean) => void;
    setIndex: (index: number) => void;
    setFollow: (follow: MapTimeFollow) => void;
    setPlaying: (playing: boolean) => void;
}

// the bar of time of the geo layers
export const useGeoTime = (layers: { access: GeoSetAccess }[], initial: MapTimeFollow = "live"): GeoTime => {
    const timeline = useMemo(() => timelineOf(layers.map((l) => l.access.manifest)), [layers]);
    const [follow, setFollow] = useState<MapTimeFollow>(initial);
    const [chosen, setChosen] = useState<number | null>(null);
    const [playing, setPlaying] = useState(false);
    // playing goes round to the first time after the last one, or stops there
    const [loop, setLoop] = useState(false);
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => setFollow(initial), [initial]);
    // live: the clock, every minute
    useEffect(() => {
        if (follow !== "live") return;
        const timer = setInterval(() => setNow(Date.now()), 60_000);
        return () => clearInterval(timer);
    }, [follow]);
    const live = liveIndex(timeline, now);
    const index = follow === "live" || chosen === null ? live : Math.min(chosen, Math.max(timeline.length - 1, 0));
    // playing: a time each 700 ms, round when it loops
    useEffect(() => {
        if (!playing || timeline.length < 2) return;
        const timer = setInterval(() => setChosen((c) => Math.min((c ?? live) + 1, loop ? Infinity : timeline.length - 1) % timeline.length), 700);
        return () => clearInterval(timer);
    }, [playing, timeline.length, live, loop]);
    // without the loop it stops at the last time
    const last = timeline.length - 1;
    useEffect(() => {
        if (playing && !loop && index >= last) setPlaying(false);
    }, [playing, loop, index, last]);
    return {
        timeline,
        index,
        follow,
        playing,
        loop,
        setLoop,
        setIndex: (i) => {
            setChosen(i);
            setFollow("bar");
        },
        setFollow: (f) => {
            if (f === "bar") setChosen(index);
            if (f === "live") setPlaying(false);
            setFollow(f);
        },
        setPlaying: (p) => {
            if (p) {
                // from the start when it stopped at the end
                setChosen(!loop && index >= last ? 0 : index);
                setFollow("bar");
            }
            setPlaying(p);
        },
    };
};

// the state of each geo layer at a time of the bar (ms), its values read from the bucket
export const useGeoLayerStates = (options: MapOptions, sets: GeoSetAccess[], time: number | undefined): GeoLayerState[] => {
    const layers = useMemo(() => geoLayersOf(options, sets), [options, sets]);
    const [states, setStates] = useState<GeoLayerState[]>([]);
    const key = layers.map(({ layer, access }) => `${JSON.stringify(layer)}@${access.manifest.path}`).join("|");
    useEffect(() => {
        let live = true;
        const base: GeoLayerState[] = layers.map(({ layer, access, variable }) => {
            const outside = time !== undefined && !coversTime(access.manifest, time);
            const state: GeoLayerState = { layer, access, variable, time: time === undefined ? 0 : nearestTime(access.manifest, time) };
            if (!outside) return state;
            const empty = { corners: access.manifest.corners, image: EMPTY_IMAGE, contours: NO_FEATURES };
            return { ...state, outside, shown: layer.type === "field" ? empty : undefined };
        });
        // what each had stays until the new values are there
        setStates((before) =>
            base.map((s) => {
                if (s.outside) return s;
                const old = before.find((b) => b.layer.id === s.layer.id && b.access.manifest.path === s.access.manifest.path);
                return old ? { ...s, values: old.values, range: old.range, shown: old.shown } : s;
            }),
        );
        base.forEach((state, k) => {
            if (state.outside) return;
            readGeoTime(state.access, state.variable, state.time)
                .then((values) => {
                    if (!live) return;
                    const range = scaleOf(state.layer, state.access, state.variable);
                    const grid = state.access.manifest.grid;
                    const shown = state.layer.type === "field" ? { ...fieldShown(grid, values, state.layer, range), corners: state.access.manifest.corners } : undefined;
                    setStates((now) => now.map((s, i) => (i === k && s.layer.id === state.layer.id ? { ...s, values, range, shown, error: undefined } : s)));
                })
                .catch((error: unknown) => {
                    if (!live) return;
                    const text = error instanceof Error ? error.message : String(error);
                    setStates((now) => now.map((s, i) => (i === k && s.layer.id === state.layer.id ? { ...s, error: text } : s)));
                });
        });
        return () => {
            live = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key, time]);
    return states;
};
