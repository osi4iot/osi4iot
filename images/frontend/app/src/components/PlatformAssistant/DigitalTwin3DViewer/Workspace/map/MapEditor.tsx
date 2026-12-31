// The editor of a Map panel (mapPanel.ts): its base map and theme, its layers (in order, the first the lowest) and the
// view it opens at, which is that of the preview: the map is moved there to choose it.
import { FC, useEffect, useId, useMemo, useRef, useState } from "react";
import styled from "styled-components";
import { ArrowDown, ArrowUp, Eye, EyeOff, Map as MapIcon, Plus, Trash2, X } from "lucide-react";
import { scrollbarStyle } from "../../../../Tools/FormTools";
import { EditorParts } from "../MarkdownPanel";
import { LiveTopic, LiveValueStore } from "../liveValues";
import { WorkspacePanel } from "../workspaceLayout";
import type { BaseMap } from "./baseMapsApi";
import type { MapAsset } from "./mapOverlays";
import type { GeoSetAccess } from "./geoSets";
import { colormapGradient } from "./geoField";
import { MapView } from "./MapView";
import {
    FLOOD_MAX_SUFFIX,
    FLOOD_SHOW,
    FLOOD_SHOW_LABELS,
    FloodShow,
    MAP_COLORMAPS,
    MAP_EXAGGERATION,
    MAP_GEOJSON_MAX_LENGTH,
    MAP_LAYER_LABELS,
    MAP_LAYER_TYPES,
    MAP_MAX_LAYERS,
    MAP_PATH,
    MAP_THEMES,
    RASTER_PRESETS,
    MapLayer,
    MapLayerType,
    MapOptions,
    MapTimeFollow,
    MapView as MapViewSettings,
    defaultMap,
    mapLayerTitle,
    newMapLayer,
    parseGeoJson,
    rasterUrlProblem,
} from "./mapPanel";
import type { Fleet } from "./fleet";

const { Backdrop, Dialog, Head, Body, Column, Preview, Help, Actions, Secondary, Primary, Close } = EditorParts;

const Settings = styled.div`
    min-height: 0;
    overflow-y: auto;
    padding-right: 6px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    ${scrollbarStyle}

    /* a fieldset is as wide as its longest word unless told otherwise: the form scrolled sideways */
    fieldset {
        min-width: 0;
        margin: 0;
        padding: 10px 12px 12px;
        border: 1px solid #262a2f;
        border-radius: 10px;
        display: flex;
        flex-direction: column;
        gap: 10px;
    }
    legend {
        padding: 0 6px;
        color: #c7cbd1;
        font-size: 13px;
        font-weight: 600;
    }
    .row {
        display: flex;
        gap: 8px;
        align-items: flex-end;
        flex-wrap: wrap;
    }
    .row > label {
        flex: 1;
        min-width: 90px;
    }
    label > span {
        display: block;
        margin-bottom: 4px;
        color: #aab0b8;
        font-size: 12px;
    }
    input,
    select,
    textarea {
        width: 100%;
        box-sizing: border-box;
    }
    input[type="color"] {
        height: 32px;
        padding: 2px;
    }
    textarea {
        min-height: 120px;
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 12px;
    }
    .error {
        margin: 0;
        color: #ef8a8a;
        font-size: 12px;
    }
    .hint {
        margin: 0;
        color: #8d949c;
        font-size: 12px;
        line-height: 1.45;
        overflow-wrap: anywhere;
    }
`;

const LayerHead = styled.div`
    display: flex;
    gap: 6px;
    align-items: center;

    input {
        flex: 1;
    }
    button {
        width: 30px;
        height: 30px;
        display: flex;
        align-items: center;
        justify-content: center;
        background: transparent;
        border: 1px solid #2c3137;
        border-radius: 8px;
        color: #c7cbd1;
        cursor: pointer;
    }
    button:disabled {
        opacity: 0.4;
        cursor: default;
    }
    svg {
        width: 15px;
        height: 15px;
    }
`;

const SmallButton = styled.button`
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 30px;
    padding: 0 10px;
    background: #1b1e22;
    border: 1px solid #2c3137;
    border-radius: 8px;
    color: #d5d9de;
    font-size: 13px;
    cursor: pointer;

    svg {
        width: 14px;
        height: 14px;
    }
`;

const COLORMAP_LABELS: Record<(typeof MAP_COLORMAPS)[number], string> = {
    turbo: "Turbo (rainbow)",
    viridis: "Viridis",
    magma: "Magma",
    coolwarm: "Cool to warm",
    blues: "Blues",
    rain: "Rain (none at the bottom)",
    comfort: "Comfort classes (1 to 5)",
};

// what keeps a map from being applied
export const mapProblems = (options: MapOptions): string[] => {
    const problems: string[] = [];
    options.layers.forEach((layer, i) => {
        const name = `Layer ${i + 1} (${mapLayerTitle(layer)})`;
        if (layer.type === "points") {
            if (!layer.topicRef) problems.push(`${name}: choose the topic of its points`);
            for (const [field, value] of [
                ["longitude", layer.lon],
                ["latitude", layer.lat],
            ] as const) {
                if (!MAP_PATH.test(value)) problems.push(`${name}: the field of the ${field} is needed (letters, digits, _ and dots)`);
            }
            for (const [field, value] of [
                ["list", layer.path],
                ["value", layer.value],
                ["label", layer.label],
            ] as const) {
                if (value && !MAP_PATH.test(value)) problems.push(`${name}: the field of the ${field} is not valid`);
            }
            if ((layer.min === undefined) !== (layer.max === undefined) || (layer.min !== undefined && layer.max !== undefined && layer.min >= layer.max)) {
                problems.push(`${name}: the scale of colours needs a minimum below its maximum`);
            }
        }
        if (layer.type === "geojson") {
            if (layer.topicRef === undefined) {
                const text = layer.geojson ?? "";
                if (text.length > MAP_GEOJSON_MAX_LENGTH) problems.push(`${name}: at most ${MAP_GEOJSON_MAX_LENGTH / 1000} kB of GeoJSON`);
                else {
                    const parsed = parseGeoJson(text);
                    if ("error" in parsed) problems.push(`${name}: ${parsed.error}`);
                }
            } else if (layer.path && !MAP_PATH.test(layer.path)) problems.push(`${name}: the field of the GeoJSON is not valid`);
        }
        if (layer.type === "raster") {
            const problem = rasterUrlProblem(layer.url);
            if (problem) problems.push(`${name}: ${problem}`);
        }
        if (layer.type === "field" || layer.type === "vectors") {
            if (!layer.set || !layer.variable) problems.push(`${name}: choose a geo set of the slide and its variable`);
        }
        if (layer.type === "flood" && !layer.set) problems.push(`${name}: choose the geo set of the flood`);
        if ((layer.type === "field" || layer.type === "vectors") && ((layer.min === undefined) !== (layer.max === undefined) || (layer.min !== undefined && layer.max !== undefined && layer.min >= layer.max))) {
            problems.push(`${name}: the scale needs a minimum below its maximum (or neither: the range of the set)`);
        }
    });
    return problems;
};

const optional = (value: string) => (value.trim() ? value.trim() : undefined);
const numberOrUndefined = (value: string) => (value.trim() === "" || !Number.isFinite(Number(value)) ? undefined : Number(value));

export interface MapEditorProps {
    panel: WorkspacePanel;
    store?: LiveValueStore;
    topics: LiveTopic[];
    baseMaps: BaseMap[];
    baseMapsLoaded: boolean;
    baseMapsError?: string | null;
    assets: MapAsset[];
    // the subassets of the digital twin's asset (fleetApi.ts), for the preview
    fleet?: Fleet;
    fleetNow?: number;
    // the geo sets of the slide (the field and vectors layers)
    geoSets?: GeoSetAccess[];
    onApply: (panel: WorkspacePanel) => void;
    onDiscard: () => void;
}

const NO_SETS: GeoSetAccess[] = [];

export const MapEditor: FC<MapEditorProps> = ({
    panel,
    store,
    topics,
    baseMaps,
    baseMapsLoaded,
    baseMapsError,
    assets,
    fleet,
    fleetNow,
    geoSets = NO_SETS,
    onApply,
    onDiscard,
}) => {
    const titleId = useId();
    const [title, setTitle] = useState(panel.title ?? "");
    const [options, setOptions] = useState<MapOptions>(() => panel.map ?? defaultMap(baseMaps[0]?.name));
    // the view of the preview as it is moved: the one saved
    const [view, setView] = useState<MapViewSettings>(options.view);
    const [goTo, setGoTo] = useState<{ view: MapViewSettings } | { bounds: [number, number, number, number] } | undefined>();
    const [adding, setAdding] = useState<MapLayerType>("points");
    const set = (change: Partial<MapOptions>) => setOptions((o) => ({ ...o, ...change }));
    const setLayer = (index: number, layer: MapLayer) => set({ layers: options.layers.map((l, i) => (i === index ? layer : l)) });
    const moveLayer = (index: number, by: number) => {
        const layers = [...options.layers];
        const [layer] = layers.splice(index, 1);
        layers.splice(index + by, 0, layer);
        set({ layers });
    };
    // a new panel: the first base map of the platform, once they are read, with the view on it
    const fresh = useRef(!panel.map);
    useEffect(() => {
        if (!fresh.current || !baseMapsLoaded) return;
        fresh.current = false;
        const first = baseMaps[0];
        if (!first) return;
        setOptions((o) => (o.basemap ? o : { ...o, basemap: first.name }));
        setGoTo({ bounds: first.bounds });
    }, [baseMapsLoaded, baseMaps]);
    const problems = useMemo(() => mapProblems(options), [options]);
    const base = baseMaps.find((m) => m.name === options.basemap);
    // the preview is drawn with the layers that have no problem (a GeoJSON being written…)
    const previewOptions = useMemo<MapOptions>(
        () => ({ ...options, layers: options.layers.filter((l) => mapProblems({ ...options, layers: [l] }).length === 0) }),
        [options],
    );
    const assetsBounds = useMemo<[number, number, number, number] | undefined>(() => {
        const placed = assets.filter((a) => Number.isFinite(a.lon) && Number.isFinite(a.lat) && !(a.lon === 0 && a.lat === 0));
        if (!placed.length) return undefined;
        const lons = placed.map((a) => a.lon);
        const lats = placed.map((a) => a.lat);
        const pad = 0.005;
        return [Math.min(...lons) - pad, Math.min(...lats) - pad, Math.max(...lons) + pad, Math.max(...lats) + pad];
    }, [assets]);

    const topicSelect = (value: string | undefined, onChange: (topicRef: string) => void, label: string, extra?: { value: string; label: string }) => (
        <select aria-label={label} value={value ?? extra?.value ?? ""} onChange={(e) => onChange(e.target.value)}>
            {extra && <option value={extra.value}>{extra.label}</option>}
            {!extra && !value && <option value="">Choose a topic</option>}
            {topics.map((t) => (
                <option key={t.ref} value={t.ref}>
                    {t.label}
                </option>
            ))}
        </select>
    );

    // the set and variable of a geo layer: the sets of the slide (and the one it names, if it is not there now)
    const geoChoice = (layer: Extract<MapLayer, { type: "field" | "vectors" }>, i: number) => {
        const n = i + 1;
        const access = geoSets.find((g) => g.manifest.name === layer.set);
        const variables = (access?.manifest.variables ?? []).filter((v) => layer.type === "field" || v.kind === "vector");
        return (
            <>
                <div className="row">
                    <label>
                        <span>Geo set</span>
                        <select
                            aria-label={`Geo set of layer ${n}`}
                            value={layer.set}
                            onChange={(e) => {
                                const next = geoSets.find((g) => g.manifest.name === e.target.value);
                                const first = next?.manifest.variables.find((v) => layer.type === "field" || v.kind === "vector");
                                setLayer(i, { ...layer, set: e.target.value, variable: first?.name ?? "" });
                            }}
                        >
                            {!layer.set && <option value="">Choose a set</option>}
                            {layer.set && !access && <option value={layer.set}>{layer.set} (not in the slide now)</option>}
                            {geoSets.map((g) => (
                                <option key={g.manifest.name} value={g.manifest.name}>
                                    {g.manifest.name}
                                    {g.manifest.source ? ` · ${g.manifest.source}` : ""}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label>
                        <span>Variable</span>
                        <select aria-label={`Variable of layer ${n}`} value={layer.variable} onChange={(e) => setLayer(i, { ...layer, variable: e.target.value })}>
                            {!variables.some((v) => v.name === layer.variable) && <option value={layer.variable}>{layer.variable || "Choose a variable"}</option>}
                            {variables.map((v) => (
                                <option key={v.name} value={v.name}>
                                    {v.name}
                                    {v.units ? ` (${v.units})` : ""}
                                    {v.kind === "vector" ? " · vector" : ""}
                                </option>
                            ))}
                        </select>
                    </label>
                </div>
                {access && (
                    <p className="hint">
                        {access.manifest.times.length} times, from {new Date(access.manifest.times[0]).toLocaleString()} to{" "}
                        {new Date(access.manifest.times[access.manifest.times.length - 1]).toLocaleString()}; a grid of {access.manifest.grid.nx} ×{" "}
                        {access.manifest.grid.ny} cells.
                    </p>
                )}
                {geoSets.length === 0 && (
                    <p className="hint">
                        The slide has no geo sets yet: a pipeline saves them, a Weather node or a Function with geo.SaveToSlide(set, {"{"}slide{"}"}).
                    </p>
                )}
            </>
        );
    };

    const layerFields = (layer: MapLayer, i: number) => {
        const n = i + 1;
        switch (layer.type) {
            case "flood": {
                // the sets of depths: those of a simulation (with their _max) and any other with a variable depth
                const names = geoSets
                    .map((g) => g.manifest.name)
                    .filter((name) => !name.endsWith(FLOOD_MAX_SUFFIX) || !geoSets.some((g) => g.manifest.name === name.slice(0, -FLOOD_MAX_SUFFIX.length)));
                const simulated = geoSets.some((g) => g.manifest.name === `${layer.set}${FLOOD_MAX_SUFFIX}`);
                const access = geoSets.find((g) => g.manifest.name === layer.set);
                const hasDepth = !!access?.manifest.variables.some((v) => v.name === "depth");
                return (
                    <>
                        <div className="row">
                            <label>
                                <span>Geo set</span>
                                <select aria-label={`Geo set of layer ${n}`} value={layer.set} onChange={(e) => setLayer(i, { ...layer, set: e.target.value })}>
                                    {!layer.set && <option value="">Choose a set</option>}
                                    {layer.set && !names.includes(layer.set) && <option value={layer.set}>{layer.set} (not in the slide now)</option>}
                                    {names.map((name) => (
                                        <option key={name} value={name}>
                                            {name}
                                            {geoSets.some((g) => g.manifest.name === `${name}${FLOOD_MAX_SUFFIX}`) ? " · simulated" : ""}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            <label>
                                <span>Show</span>
                                <select aria-label={`What layer ${n} shows`} value={layer.show} onChange={(e) => setLayer(i, { ...layer, show: e.target.value as FloodShow })}>
                                    {FLOOD_SHOW.map((show) => (
                                        <option key={show} value={show}>
                                            {FLOOD_SHOW_LABELS[show]}
                                        </option>
                                    ))}
                                </select>
                            </label>
                        </div>
                        <div className="row">
                            <label>
                                <span>Hide below (m)</span>
                                <input
                                    aria-label={`Least depth of layer ${n}`}
                                    type="number"
                                    min={0}
                                    max={10}
                                    step={0.01}
                                    value={layer.minDepth}
                                    disabled={layer.show === "arrival"}
                                    onChange={(e) => setLayer(i, { ...layer, minDepth: Math.min(10, Math.max(0, Number(e.target.value) || 0)) })}
                                />
                            </label>
                            <label>
                                <span>Scale to (m)</span>
                                <input
                                    aria-label={`Greatest depth of the scale of layer ${n}`}
                                    type="number"
                                    min={0.01}
                                    step="any"
                                    placeholder="(the set's)"
                                    disabled={layer.show === "arrival"}
                                    defaultValue={layer.max ?? ""}
                                    onChange={(e) => {
                                        const max = numberOrUndefined(e.target.value);
                                        setLayer(i, { ...layer, max: max !== undefined && max >= 0.01 ? max : undefined });
                                    }}
                                />
                            </label>
                            <label>
                                <span>Opacity</span>
                                <input
                                    aria-label={`Opacity of layer ${n}`}
                                    type="range"
                                    min={0}
                                    max={1}
                                    step={0.05}
                                    value={layer.opacity}
                                    onChange={(e) => setLayer(i, { ...layer, opacity: Number(e.target.value) })}
                                />
                            </label>
                            <label style={{ flex: "0 0 auto", display: "flex", gap: 6, alignItems: "center" }}>
                                <input
                                    aria-label={`Isolines of layer ${n}`}
                                    type="checkbox"
                                    style={{ width: "auto" }}
                                    checked={!!layer.contours}
                                    onChange={(e) => setLayer(i, { ...layer, contours: e.target.checked || undefined })}
                                />
                                Isolines
                            </label>
                        </div>
                        {layer.set && access && !hasDepth && layer.show === "depth" && (
                            <p className="hint">The set {layer.set} has no variable depth: choose a set of depths (a simulated flood, or a map of depths read by a Raster node with the variable depth).</p>
                        )}
                        {layer.set && !simulated && layer.show !== "depth" && (
                            <p className="hint">The greatest depth and the arrival come from the set {`${layer.set}${FLOOD_MAX_SUFFIX}`}, which a simulated flood leaves beside its set.</p>
                        )}
                        <p className="hint">
                            A flood simulated by a FEM Runner node of type flood leaves two sets in the slide: its name, with the depth and the velocity at each
                            time kept (the bar at the bottom of the map moves through them; a Vectors layer of its velocity shows the current), and its name with
                            _max, with the greatest depth and speed and the arrival of the water in hours from the start.
                        </p>
                    </>
                );
            }
            case "radar":
                return (
                    <>
                        <div className="row">
                            <label>
                                <span>Opacity</span>
                                <input
                                    aria-label={`Opacity of layer ${n}`}
                                    type="range"
                                    min={0}
                                    max={1}
                                    step={0.05}
                                    value={layer.opacity}
                                    onChange={(e) => setLayer(i, { ...layer, opacity: Number(e.target.value) })}
                                />
                            </label>
                            <label style={{ flex: "0 0 auto", display: "flex", gap: 6, alignItems: "center" }}>
                                <input
                                    aria-label={`Smooth layer ${n}`}
                                    type="checkbox"
                                    style={{ width: "auto" }}
                                    checked={!!layer.smooth}
                                    onChange={(e) => setLayer(i, { ...layer, smooth: e.target.checked || undefined })}
                                />
                                Smooth
                            </label>
                            <label style={{ flex: "0 0 auto", display: "flex", gap: 6, alignItems: "center" }}>
                                <input
                                    aria-label={`Snow of layer ${n}`}
                                    type="checkbox"
                                    style={{ width: "auto" }}
                                    checked={!!layer.snow}
                                    onChange={(e) => setLayer(i, { ...layer, snow: e.target.checked || undefined })}
                                />
                                Snow in its colours
                            </label>
                        </div>
                        <p className="hint">
                            The composite of the weather radars of the world by RainViewer: the past 2 hours, every 10 minutes (free, with its attribution).
                            It shows the frame of the time bar when the bar is within those 2 hours, and else the last one. Its tiles go to zoom 7 (about 1 km
                            a pixel): closer, they are enlarged.
                        </p>
                    </>
                );
            case "field":
                return (
                    <>
                        {geoChoice(layer, i)}
                        <div className="row">
                            <label>
                                <span>Colour scale</span>
                                <select
                                    aria-label={`Colour scale of layer ${n}`}
                                    value={layer.colormap}
                                    onChange={(e) => setLayer(i, { ...layer, colormap: e.target.value as (typeof MAP_COLORMAPS)[number] })}
                                >
                                    {MAP_COLORMAPS.map((c) => (
                                        <option key={c} value={c}>
                                            {COLORMAP_LABELS[c]}
                                        </option>
                                    ))}
                                </select>
                                <div style={{ height: 6, marginTop: 4, borderRadius: 2, background: colormapGradient(layer.colormap) }} />
                            </label>
                            <label>
                                <span>Scale from</span>
                                <input
                                    aria-label={`Scale minimum of layer ${n}`}
                                    type="number"
                                    step="any"
                                    placeholder="(the set's)"
                                    defaultValue={layer.min ?? ""}
                                    onChange={(e) => setLayer(i, { ...layer, min: numberOrUndefined(e.target.value) })}
                                />
                            </label>
                            <label>
                                <span>to</span>
                                <input
                                    aria-label={`Scale maximum of layer ${n}`}
                                    type="number"
                                    step="any"
                                    placeholder="(the set's)"
                                    defaultValue={layer.max ?? ""}
                                    onChange={(e) => setLayer(i, { ...layer, max: numberOrUndefined(e.target.value) })}
                                />
                            </label>
                        </div>
                        <div className="row">
                            <label>
                                <span>Opacity</span>
                                <input
                                    aria-label={`Opacity of layer ${n}`}
                                    type="range"
                                    min={0}
                                    max={1}
                                    step={0.05}
                                    value={layer.opacity}
                                    onChange={(e) => setLayer(i, { ...layer, opacity: Number(e.target.value) })}
                                />
                            </label>
                            <label style={{ flex: "0 0 auto", display: "flex", gap: 6, alignItems: "center" }}>
                                <input
                                    aria-label={`Isolines of layer ${n}`}
                                    type="checkbox"
                                    style={{ width: "auto" }}
                                    checked={!!layer.contours}
                                    onChange={(e) => setLayer(i, { ...layer, contours: e.target.checked || undefined })}
                                />
                                Isolines
                            </label>
                            <label>
                                <span>Levels</span>
                                <input
                                    aria-label={`Levels of layer ${n}`}
                                    type="number"
                                    min={2}
                                    max={30}
                                    disabled={!layer.contours}
                                    value={layer.contourLevels ?? 10}
                                    onChange={(e) => setLayer(i, { ...layer, contourLevels: Math.min(30, Math.max(2, Math.round(Number(e.target.value) || 10))) })}
                                />
                            </label>
                            <label>
                                <span>Units</span>
                                <input
                                    aria-label={`Units of layer ${n}`}
                                    value={layer.units ?? ""}
                                    maxLength={20}
                                    placeholder="(the set's)"
                                    onChange={(e) => setLayer(i, { ...layer, units: optional(e.target.value) })}
                                />
                            </label>
                        </div>
                        <p className="hint">A vector variable is drawn by its magnitude (the speed of the wind). The bar at the bottom of the map chooses the time.</p>
                    </>
                );
            case "vectors":
                return (
                    <>
                        {geoChoice(layer, i)}
                        <div className="row">
                            <label>
                                <span>Particles</span>
                                <input
                                    aria-label={`Particles of layer ${n}`}
                                    type="number"
                                    min={100}
                                    max={10000}
                                    step={100}
                                    value={layer.particles}
                                    onChange={(e) => setLayer(i, { ...layer, particles: Math.min(10000, Math.max(100, Math.round(Number(e.target.value) || 2000))) })}
                                />
                            </label>
                            <label>
                                <span>Speed</span>
                                <input
                                    aria-label={`Speed of layer ${n}`}
                                    type="range"
                                    min={0.1}
                                    max={5}
                                    step={0.1}
                                    value={layer.speed}
                                    onChange={(e) => setLayer(i, { ...layer, speed: Number(e.target.value) })}
                                />
                            </label>
                            <label>
                                <span>Opacity</span>
                                <input
                                    aria-label={`Opacity of layer ${n}`}
                                    type="range"
                                    min={0}
                                    max={1}
                                    step={0.05}
                                    value={layer.opacity}
                                    onChange={(e) => setLayer(i, { ...layer, opacity: Number(e.target.value) })}
                                />
                            </label>
                        </div>
                        <div className="row">
                            <label>
                                <span>Colour scale</span>
                                <select
                                    aria-label={`Colour scale of layer ${n}`}
                                    value={layer.colormap ?? ""}
                                    onChange={(e) => {
                                        const { colormap: _colormap, min, max, ...rest } = layer;
                                        const colormap = MAP_COLORMAPS.find((c) => c === e.target.value);
                                        setLayer(i, colormap ? { ...rest, colormap, min, max } : rest);
                                    }}
                                >
                                    <option value="">None (one colour)</option>
                                    {MAP_COLORMAPS.map((c) => (
                                        <option key={c} value={c}>
                                            {COLORMAP_LABELS[c]}
                                        </option>
                                    ))}
                                </select>
                                {layer.colormap && <div style={{ height: 6, marginTop: 4, borderRadius: 2, background: colormapGradient(layer.colormap) }} />}
                            </label>
                            {layer.colormap ? (
                                <>
                                    <label>
                                        <span>Scale from</span>
                                        <input
                                            aria-label={`Scale minimum of layer ${n}`}
                                            type="number"
                                            step="any"
                                            placeholder="(the set's)"
                                            defaultValue={layer.min ?? ""}
                                            onChange={(e) => setLayer(i, { ...layer, min: numberOrUndefined(e.target.value) })}
                                        />
                                    </label>
                                    <label>
                                        <span>to</span>
                                        <input
                                            aria-label={`Scale maximum of layer ${n}`}
                                            type="number"
                                            step="any"
                                            placeholder="(the set's)"
                                            defaultValue={layer.max ?? ""}
                                            onChange={(e) => setLayer(i, { ...layer, max: numberOrUndefined(e.target.value) })}
                                        />
                                    </label>
                                </>
                            ) : (
                                <label style={{ flex: "0 0 70px" }}>
                                    <span>Colour</span>
                                    <input aria-label={`Colour of layer ${n}`} type="color" value={layer.color} onChange={(e) => setLayer(i, { ...layer, color: e.target.value })} />
                                </label>
                            )}
                        </div>
                        <p className="hint">Particles that move with the vectors (east and north components) and leave a trail; the fastest crosses a cell in some 20 frames at speed 1.</p>
                    </>
                );
            case "assets":
                return (
                    <div className="row">
                        <label>
                            <span>Which</span>
                            <select
                                aria-label={`Assets of layer ${n}`}
                                value={layer.scope}
                                onChange={(e) => {
                                    const scope = e.target.value === "twin" || e.target.value === "subassets" ? e.target.value : "group";
                                    const { trailHours: _trail, ...rest } = layer;
                                    setLayer(i, scope === "subassets" ? { ...layer, scope } : { ...rest, scope });
                                }}
                            >
                                <option value="group">Every root asset of the group</option>
                                <option value="twin">The digital twin's asset</option>
                                <option value="subassets">The subassets of the digital twin's asset (live)</option>
                            </select>
                        </label>
                        {layer.scope === "subassets" && (
                            <label style={{ flex: "0 0 130px" }}>
                                <span>Trail</span>
                                <select
                                    aria-label={`Trail of layer ${n}`}
                                    value={layer.trailHours ?? 0}
                                    onChange={(e) => {
                                        const hours = Number(e.target.value);
                                        const { trailHours: _trail, ...rest } = layer;
                                        setLayer(i, hours > 0 ? { ...layer, trailHours: hours } : rest);
                                    }}
                                >
                                    <option value={0}>None</option>
                                    <option value={1}>Last hour</option>
                                    <option value={6}>Last 6 h</option>
                                    <option value={24}>Last 24 h</option>
                                    <option value={168}>Last 7 days</option>
                                </select>
                            </label>
                        )}
                        <label style={{ flex: "0 0 70px" }}>
                            <span>Colour</span>
                            <input aria-label={`Colour of layer ${n}`} type="color" value={layer.color} onChange={(e) => setLayer(i, { ...layer, color: e.target.value })} />
                        </label>
                    </div>
                );
            case "points":
                return (
                    <>
                        <div className="row">
                            <label>
                                <span>Topic</span>
                                {topicSelect(layer.topicRef, (topicRef) => setLayer(i, { ...layer, topicRef }), `Topic of layer ${n}`)}
                            </label>
                            <label>
                                <span>List of points (field)</span>
                                <input
                                    aria-label={`List of points of layer ${n}`}
                                    value={layer.path ?? ""}
                                    placeholder="(the message is one point)"
                                    onChange={(e) => setLayer(i, { ...layer, path: optional(e.target.value) })}
                                />
                            </label>
                        </div>
                        <div className="row">
                            {(
                                [
                                    ["lon", "Longitude"],
                                    ["lat", "Latitude"],
                                    ["value", "Value"],
                                    ["label", "Label"],
                                ] as const
                            ).map(([key, text]) => (
                                <label key={key}>
                                    <span>{text}</span>
                                    <input
                                        aria-label={`${text} field of layer ${n}`}
                                        value={layer[key] ?? ""}
                                        placeholder={key === "value" || key === "label" ? "(none)" : key}
                                        onChange={(e) =>
                                            setLayer(i, { ...layer, [key]: key === "lon" || key === "lat" ? e.target.value.trim() : optional(e.target.value) })
                                        }
                                    />
                                </label>
                            ))}
                        </div>
                        <div className="row">
                            <label>
                                <span>Units</span>
                                <input aria-label={`Units of layer ${n}`} value={layer.units ?? ""} maxLength={20} onChange={(e) => setLayer(i, { ...layer, units: optional(e.target.value) })} />
                            </label>
                            <label>
                                <span>Scale from</span>
                                <input
                                    aria-label={`Scale minimum of layer ${n}`}
                                    type="number"
                                    step="any"
                                    defaultValue={layer.min ?? ""}
                                    onChange={(e) => setLayer(i, { ...layer, min: numberOrUndefined(e.target.value) })}
                                />
                            </label>
                            <label>
                                <span>to</span>
                                <input
                                    aria-label={`Scale maximum of layer ${n}`}
                                    type="number"
                                    step="any"
                                    defaultValue={layer.max ?? ""}
                                    onChange={(e) => setLayer(i, { ...layer, max: numberOrUndefined(e.target.value) })}
                                />
                            </label>
                            <label style={{ flex: "0 0 70px" }}>
                                <span>Colour</span>
                                <input aria-label={`Colour of layer ${n}`} type="color" value={layer.color} onChange={(e) => setLayer(i, { ...layer, color: e.target.value })} />
                            </label>
                        </div>
                        <p className="hint">
                            The items of the list (or the message itself) with their longitude and latitude (degrees). With a scale, each point is coloured
                            by its value, blue at its minimum and red at its maximum.
                        </p>
                    </>
                );
            case "geojson": {
                const written = layer.topicRef === undefined;
                const parsed = written ? parseGeoJson(layer.geojson ?? "") : null;
                return (
                    <>
                        <div className="row">
                            <label>
                                <span>Source</span>
                                {topicSelect(
                                    layer.topicRef,
                                    (topicRef) =>
                                        setLayer(
                                            i,
                                            topicRef
                                                ? { ...layer, topicRef, geojson: undefined, path: layer.path ?? "geojson" }
                                                : { ...layer, topicRef: undefined, path: undefined, geojson: layer.geojson ?? '{"type": "FeatureCollection", "features": []}' },
                                        ),
                                    `Source of layer ${n}`,
                                    { value: "", label: "Written here" },
                                )}
                            </label>
                            {!written && (
                                <label>
                                    <span>Field of the GeoJSON</span>
                                    <input
                                        aria-label={`Field of the GeoJSON of layer ${n}`}
                                        value={layer.path ?? ""}
                                        placeholder="(the message is the GeoJSON)"
                                        onChange={(e) => setLayer(i, { ...layer, path: optional(e.target.value) })}
                                    />
                                </label>
                            )}
                        </div>
                        {written && (
                            <label>
                                <span>GeoJSON (a FeatureCollection, a Feature or a geometry; longitude, latitude)</span>
                                <textarea
                                    aria-label={`GeoJSON of layer ${n}`}
                                    value={layer.geojson ?? ""}
                                    spellCheck={false}
                                    onChange={(e) => setLayer(i, { ...layer, geojson: e.target.value })}
                                />
                                {parsed && "error" in parsed && <p className="error">{parsed.error}</p>}
                            </label>
                        )}
                        <div className="row">
                            <label>
                                <span>Label (a property)</span>
                                <input aria-label={`Label of layer ${n}`} value={layer.label ?? ""} placeholder="(none)" onChange={(e) => setLayer(i, { ...layer, label: optional(e.target.value) })} />
                            </label>
                            <label>
                                <span>Fill opacity</span>
                                <input
                                    aria-label={`Opacity of layer ${n}`}
                                    type="range"
                                    min={0}
                                    max={1}
                                    step={0.05}
                                    value={layer.opacity}
                                    onChange={(e) => setLayer(i, { ...layer, opacity: Number(e.target.value) })}
                                />
                            </label>
                            <label style={{ flex: "0 0 70px" }}>
                                <span>Colour</span>
                                <input aria-label={`Colour of layer ${n}`} type="color" value={layer.color} onChange={(e) => setLayer(i, { ...layer, color: e.target.value })} />
                            </label>
                        </div>
                    </>
                );
            }
            case "raster": {
                const problem = rasterUrlProblem(layer.url);
                const preset = RASTER_PRESETS.find((p) => p.url === layer.url);
                return (
                    <>
                        <label>
                            <span>Service</span>
                            <select
                                aria-label={`Service of layer ${n}`}
                                value={preset?.name ?? ""}
                                onChange={(e) => {
                                    const p = RASTER_PRESETS.find((x) => x.name === e.target.value);
                                    if (p) setLayer(i, { ...layer, url: p.url, attribution: p.attribution, opacity: p.opacity, tileSize: 256 });
                                }}
                            >
                                <option value="">Another (its address below)</option>
                                {RASTER_PRESETS.map((p) => (
                                    <option key={p.name} value={p.name}>
                                        {p.label}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label>
                            <span>Address of the tiles</span>
                            <input
                                aria-label={`Address of the tiles of layer ${n}`}
                                value={layer.url}
                                placeholder="https://…/{z}/{x}/{y}.png  or  https://…?SERVICE=WMS&…&BBOX={bbox-epsg-3857}"
                                onChange={(e) => setLayer(i, { ...layer, url: e.target.value.trim() })}
                            />
                            {layer.url && problem && <p className="error">{problem}</p>}
                        </label>
                        <div className="row">
                            <label>
                                <span>Tile size</span>
                                <select
                                    aria-label={`Tile size of layer ${n}`}
                                    value={layer.tileSize}
                                    onChange={(e) => setLayer(i, { ...layer, tileSize: e.target.value === "512" ? 512 : 256 })}
                                >
                                    <option value="256">256 px</option>
                                    <option value="512">512 px</option>
                                </select>
                            </label>
                            <label>
                                <span>Opacity</span>
                                <input
                                    aria-label={`Opacity of layer ${n}`}
                                    type="range"
                                    min={0}
                                    max={1}
                                    step={0.05}
                                    value={layer.opacity}
                                    onChange={(e) => setLayer(i, { ...layer, opacity: Number(e.target.value) })}
                                />
                            </label>
                        </div>
                        <label>
                            <span>Attribution (what the service asks to show)</span>
                            <input
                                aria-label={`Attribution of layer ${n}`}
                                value={layer.attribution ?? ""}
                                maxLength={300}
                                onChange={(e) => setLayer(i, { ...layer, attribution: optional(e.target.value) })}
                            />
                        </label>
                        <p className="hint">
                            A WMS gives its tiles with SERVICE=WMS&amp;REQUEST=GetMap&amp;CRS=EPSG:3857&amp;WIDTH=256&amp;HEIGHT=256&amp;BBOX={"{bbox-epsg-3857}"}
                            (the flood zones of SNCZI, the orthophotos of PNOA…). The service must accept requests from the browser.
                        </p>
                    </>
                );
            }
        }
    };

    return (
        <Backdrop>
            <Dialog
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                onKeyDown={(e) => {
                    if (e.key === "Escape") {
                        e.stopPropagation();
                        onDiscard();
                    }
                }}
                onSubmit={(e) => {
                    e.preventDefault();
                    if (problems.length) return;
                    const map: MapOptions = { ...options, view };
                    if (!map.basemap) delete map.basemap;
                    const next: WorkspacePanel = { ...panel, map };
                    if (title.trim()) next.title = title.trim().slice(0, 80);
                    else delete next.title;
                    onApply(next);
                }}
            >
                <Head>
                    <h2 id={titleId}>
                        <MapIcon aria-hidden="true" />
                        Edit Map
                    </h2>
                    <Close type="button" aria-label="Discard the changes" onClick={onDiscard}>
                        <X aria-hidden="true" />
                    </Close>
                </Head>
                <label>
                    <span>Title (optional)</span>
                    <input value={title} maxLength={80} placeholder="Map" onChange={(e) => setTitle(e.target.value)} style={{ width: "100%" }} />
                </label>
                <Body style={{ gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1.15fr)" }}>
                    <Settings>
                        <fieldset>
                            <legend>Base map</legend>
                            <div className="row">
                                <label>
                                    <span>Map</span>
                                    <select aria-label="Base map" value={options.basemap ?? ""} onChange={(e) => set({ basemap: e.target.value || undefined })}>
                                        <option value="">None</option>
                                        {options.basemap && !base && <option value={options.basemap}>{options.basemap} (not in the account)</option>}
                                        {baseMaps.map((m) => (
                                            <option key={m.name} value={m.name}>
                                                {m.name}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                                <label>
                                    <span>Theme</span>
                                    <select aria-label="Theme" value={options.theme} onChange={(e) => set({ theme: e.target.value as MapOptions["theme"] })}>
                                        {MAP_THEMES.map((t) => (
                                            <option key={t} value={t}>
                                                {t === "light" ? "Light" : "Dark"}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                            </div>
                            {baseMapsError ? (
                                <p className="error">The base maps could not be read: {baseMapsError}</p>
                            ) : baseMapsLoaded && baseMaps.length === 0 ? (
                                <p className="hint">
                                    The account has no base maps yet: its administrator adds them in Account admin → Maps.
                                </p>
                            ) : base ? (
                                <p className="hint">
                                    Zooms {base.minZoom} to {base.maxZoom}, from {base.bounds[0].toFixed(3)}, {base.bounds[1].toFixed(3)} to {base.bounds[2].toFixed(3)},{" "}
                                    {base.bounds[3].toFixed(3)}.
                                </p>
                            ) : null}
                        </fieldset>
                        <fieldset>
                            <legend>Relief</legend>
                            {(() => {
                                // the sets with an elevation: a scalar variable
                                const withScalar = geoSets.filter((g) => g.manifest.variables.some((v) => v.kind === "scalar"));
                                const terrain = options.terrain;
                                const access = terrain ? geoSets.find((g) => g.manifest.name === terrain.set) : undefined;
                                const scalars = (access?.manifest.variables ?? []).filter((v) => v.kind === "scalar");
                                return (
                                    <>
                                        <div className="row">
                                            <label>
                                                <span>Terrain</span>
                                                <select
                                                    aria-label="Terrain"
                                                    value={terrain?.set ?? ""}
                                                    onChange={(e) => {
                                                        const next = geoSets.find((g) => g.manifest.name === e.target.value);
                                                        const variable =
                                                            next?.manifest.variables.find((v) => v.kind === "scalar" && /elev|height|alt|dem|mdt|z$/i.test(v.name)) ??
                                                            next?.manifest.variables.find((v) => v.kind === "scalar");
                                                        set({
                                                            terrain:
                                                                next && variable
                                                                    ? { set: next.manifest.name, variable: variable.name, exaggeration: terrain?.exaggeration ?? 1, hillshade: terrain?.hillshade ?? true }
                                                                    : undefined,
                                                        });
                                                    }}
                                                >
                                                    <option value="">Flat (no relief)</option>
                                                    {terrain && !access && <option value={terrain.set}>{terrain.set} (not in the slide)</option>}
                                                    {withScalar.map((g) => (
                                                        <option key={g.manifest.name} value={g.manifest.name}>
                                                            {g.manifest.name}
                                                        </option>
                                                    ))}
                                                </select>
                                            </label>
                                            {terrain && (
                                                <label>
                                                    <span>Elevation</span>
                                                    <select aria-label="Elevation" value={terrain.variable} onChange={(e) => set({ terrain: { ...terrain, variable: e.target.value } })}>
                                                        {!scalars.some((v) => v.name === terrain.variable) && <option value={terrain.variable}>{terrain.variable}</option>}
                                                        {scalars.map((v) => (
                                                            <option key={v.name} value={v.name}>
                                                                {v.name}
                                                                {v.units ? ` (${v.units})` : ""}
                                                            </option>
                                                        ))}
                                                    </select>
                                                </label>
                                            )}
                                        </div>
                                        {terrain && (
                                            <div className="row">
                                                <label>
                                                    <span>Exaggeration</span>
                                                    <input
                                                        aria-label="Exaggeration"
                                                        type="number"
                                                        min={MAP_EXAGGERATION[0]}
                                                        max={MAP_EXAGGERATION[1]}
                                                        step={0.1}
                                                        value={terrain.exaggeration}
                                                        onChange={(e) => {
                                                            const v = Number(e.target.value);
                                                            if (Number.isFinite(v)) set({ terrain: { ...terrain, exaggeration: Math.min(MAP_EXAGGERATION[1], Math.max(MAP_EXAGGERATION[0], v)) } });
                                                        }}
                                                    />
                                                </label>
                                                <label style={{ flex: "0 0 auto", display: "flex", gap: 6, alignItems: "center" }}>
                                                    <input
                                                        aria-label="Shading of the slopes"
                                                        type="checkbox"
                                                        style={{ width: "auto" }}
                                                        checked={!!terrain.hillshade}
                                                        onChange={(e) => set({ terrain: { ...terrain, hillshade: e.target.checked || undefined } })}
                                                    />
                                                    Shading
                                                </label>
                                            </div>
                                        )}
                                        <p className="hint">
                                            {withScalar.length === 0
                                                ? "A Raster node saves a terrain in the slide (Copernicus DEM, the MDT of the IGN, an own GeoTIFF): then it can be the relief of the map."
                                                : "The elevation of a set of the slide (in metres), drawn in 3D: tilt the view (pitch) to see it. Outside its grid the map is flat at the height of its edge."}
                                        </p>
                                    </>
                                );
                            })()}
                        </fieldset>
                        {options.layers.some((l) => l.type === "field" || l.type === "vectors" || l.type === "flood") && (
                            <fieldset>
                                <legend>Time of the fields</legend>
                                <label>
                                    <span>The panel opens</span>
                                    <select
                                        aria-label="Time of the fields"
                                        value={options.time?.follow ?? "live"}
                                        onChange={(e) => set({ time: { follow: e.target.value as MapTimeFollow } })}
                                    >
                                        <option value="live">Following the clock (live)</option>
                                        <option value="bar">At the time nearest to now, without moving</option>
                                    </select>
                                </label>
                            </fieldset>
                        )}
                        {options.layers.map((layer, i) => (
                            <fieldset key={layer.id}>
                                <legend>
                                    {i + 1}. {MAP_LAYER_LABELS[layer.type]}
                                </legend>
                                <LayerHead>
                                    <input
                                        aria-label={`Title of layer ${i + 1}`}
                                        value={layer.title ?? ""}
                                        maxLength={80}
                                        placeholder={MAP_LAYER_LABELS[layer.type]}
                                        onChange={(e) => setLayer(i, { ...layer, title: optional(e.target.value) })}
                                    />
                                    <button
                                        type="button"
                                        aria-label={layer.hidden ? `Show layer ${i + 1}` : `Hide layer ${i + 1}`}
                                        onClick={() => setLayer(i, { ...layer, hidden: layer.hidden ? undefined : true })}
                                    >
                                        {layer.hidden ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                                    </button>
                                    <button type="button" aria-label={`Move layer ${i + 1} down`} disabled={i === 0} onClick={() => moveLayer(i, -1)}>
                                        <ArrowDown aria-hidden="true" />
                                    </button>
                                    <button type="button" aria-label={`Move layer ${i + 1} up`} disabled={i === options.layers.length - 1} onClick={() => moveLayer(i, 1)}>
                                        <ArrowUp aria-hidden="true" />
                                    </button>
                                    <button type="button" aria-label={`Remove layer ${i + 1}`} onClick={() => set({ layers: options.layers.filter((_, j) => j !== i) })}>
                                        <Trash2 aria-hidden="true" />
                                    </button>
                                </LayerHead>
                                {layerFields(layer, i)}
                            </fieldset>
                        ))}
                        {options.layers.length < MAP_MAX_LAYERS && (
                            <div className="row" style={{ alignItems: "center" }}>
                                <select aria-label="Type of the new layer" value={adding} onChange={(e) => setAdding(e.target.value as MapLayerType)} style={{ flex: 1 }}>
                                    {MAP_LAYER_TYPES.map((t) => (
                                        <option key={t} value={t}>
                                            {MAP_LAYER_LABELS[t]}
                                        </option>
                                    ))}
                                </select>
                                <SmallButton
                                    type="button"
                                    onClick={() => {
                                        // a geo layer starts on the first set (and vector, for particles) of the slide
                                        const withVector = geoSets.find((g) => g.manifest.variables.some((v) => v.kind === "vector"));
                                        // a flood: a simulated one first
                                        const flood =
                                            geoSets.find((g) => geoSets.some((m) => m.manifest.name === `${g.manifest.name}${FLOOD_MAX_SUFFIX}`)) ??
                                            geoSets.find((g) => g.manifest.variables.some((v) => v.name === "depth"));
                                        const first = adding === "vectors" ? withVector : adding === "flood" ? flood : geoSets[0];
                                        const variable = first?.manifest.variables.find((v) => adding !== "vectors" || v.kind === "vector");
                                        const geo = first && variable ? { set: first.manifest.name, variable: variable.name } : undefined;
                                        set({ layers: [...options.layers, newMapLayer(adding, options.layers, topics.find((t) => t.ref === "dtm2sim")?.ref ?? topics[0]?.ref, geo)] });
                                    }}
                                >
                                    <Plus aria-hidden="true" />
                                    Add layer
                                </SmallButton>
                            </div>
                        )}
                        <p className="hint">The layers are drawn in their order: the first, at the bottom.</p>
                    </Settings>
                    <Column>
                        <span className="label">Preview: the panel opens at the view you leave here</span>
                        <Preview aria-label="Preview">
                            <MapView
                                options={previewOptions}
                                baseMaps={baseMaps}
                                baseMapsLoaded={baseMapsLoaded}
                                store={store}
                                assets={assets}
                                fleet={fleet}
                                fleetNow={fleetNow}
                                onViewChange={setView}
                                goTo={goTo}
                                label="Preview of the map"
                                geoSets={geoSets}
                                layerMenu={false}
                            />
                        </Preview>
                        <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
                            {base && (
                                <SmallButton type="button" onClick={() => setGoTo({ bounds: base.bounds })}>
                                    Fit to the base map
                                </SmallButton>
                            )}
                            {assetsBounds && (
                                <SmallButton type="button" onClick={() => setGoTo({ bounds: assetsBounds })}>
                                    Fit to the assets
                                </SmallButton>
                            )}
                        </div>
                    </Column>
                </Body>
                {problems.length > 0 && (
                    <Help role="status" style={{ color: "#ef8a8a" }}>
                        {problems.join(" · ")}
                    </Help>
                )}
                <Actions>
                    <Secondary type="button" onClick={onDiscard}>
                        Discard
                    </Secondary>
                    <Primary type="submit" disabled={problems.length > 0} style={problems.length ? { opacity: 0.5, cursor: "not-allowed" } : undefined}>
                        Apply
                    </Primary>
                </Actions>
            </Dialog>
        </Backdrop>
    );
};

export default MapEditor;
