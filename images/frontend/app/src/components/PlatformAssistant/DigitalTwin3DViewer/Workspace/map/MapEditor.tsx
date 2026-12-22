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
import { MapView } from "./MapView";
import {
    MAP_GEOJSON_MAX_LENGTH,
    MAP_LAYER_LABELS,
    MAP_LAYER_TYPES,
    MAP_MAX_LAYERS,
    MAP_PATH,
    MAP_THEMES,
    MapLayer,
    MapLayerType,
    MapOptions,
    MapView as MapViewSettings,
    defaultMap,
    mapLayerTitle,
    newMapLayer,
    parseGeoJson,
    rasterUrlProblem,
} from "./mapPanel";

const { Backdrop, Dialog, Head, Body, Column, Preview, Help, Actions, Secondary, Primary, Close } = EditorParts;

const Settings = styled.div`
    min-height: 0;
    overflow-y: auto;
    padding-right: 6px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    ${scrollbarStyle}

    fieldset {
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
    onApply: (panel: WorkspacePanel) => void;
    onDiscard: () => void;
}

export const MapEditor: FC<MapEditorProps> = ({ panel, store, topics, baseMaps, baseMapsLoaded, baseMapsError, assets, onApply, onDiscard }) => {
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

    const layerFields = (layer: MapLayer, i: number) => {
        const n = i + 1;
        switch (layer.type) {
            case "assets":
                return (
                    <div className="row">
                        <label>
                            <span>Which</span>
                            <select
                                aria-label={`Assets of layer ${n}`}
                                value={layer.scope}
                                onChange={(e) => setLayer(i, { ...layer, scope: e.target.value === "twin" ? "twin" : "group" })}
                            >
                                <option value="group">Every asset of the group</option>
                                <option value="twin">The digital twin's asset</option>
                            </select>
                        </label>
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
                return (
                    <>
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
                                        {options.basemap && !base && <option value={options.basemap}>{options.basemap} (not on the platform)</option>}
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
                                    The platform has no base maps yet: its administrator adds them with <code>osi4iot maps add NAME --bbox W,S,E,N</code>.
                                </p>
                            ) : base ? (
                                <p className="hint">
                                    Zooms {base.minZoom} to {base.maxZoom}, from {base.bounds[0].toFixed(3)}, {base.bounds[1].toFixed(3)} to {base.bounds[2].toFixed(3)},{" "}
                                    {base.bounds[3].toFixed(3)}.
                                </p>
                            ) : null}
                        </fieldset>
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
                                    onClick={() => set({ layers: [...options.layers, newMapLayer(adding, options.layers, topics.find((t) => t.ref === "dtm2sim")?.ref ?? topics[0]?.ref)] })}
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
                                onViewChange={setView}
                                goTo={goTo}
                                label="Preview of the map"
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
