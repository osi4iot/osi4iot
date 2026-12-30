// What a Map panel shows of its geo layers besides the map: the bar of time (play, loop, live), the menu of the layers
// shown, the scale of each field, the values under the pointer and the series of a point that was clicked.
import { FC, useEffect, useRef, useState } from "react";
import styled from "styled-components";
import { Layers, Pause, Play, Radio, Repeat, X } from "lucide-react";
import { MAP_LAYER_LABELS, MapLayer, MapTimeFollow } from "./mapPanel";
import { colormapGradient } from "./geoField";
import type { GeoLayerState } from "./geoLayers";

// the height of the bar of time (px), which goes over the credits of the map (--map-foot, MapView)
export const TIME_BAR_HEIGHT = 36;

const Bar = styled.div`
    position: absolute;
    left: 50%;
    bottom: var(--map-foot, 34px);
    box-sizing: border-box;
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    gap: 8px;
    width: min(560px, calc(100% - 24px));
    padding: 6px 10px;
    border-radius: 8px;
    background: rgba(22, 25, 29, 0.82);
    color: #e9ecef;
    font-size: 12px;

    input[type="range"] {
        flex: 1;
        min-width: 60px;
    }
    button {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 3px 6px;
        border: 1px solid #495057;
        border-radius: 5px;
        background: transparent;
        color: inherit;
        cursor: pointer;
        font-size: 12px;
    }
    button[aria-pressed="true"] {
        background: #2f7cf6;
        border-color: #2f7cf6;
    }
`;

export const timeText = (ms: number): string =>
    new Date(ms).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

// how far a time of the bar is from now: "now", "in 5 h", "3 h ago", "in 2 d 4 h"
export const fromNow = (ms: number, now: number): string => {
    const minutes = Math.round((ms - now) / 60_000);
    const size = Math.abs(minutes);
    if (size < 30) return "now";
    const hours = Math.round(size / 60);
    const text = size < 90 ? `${size} min` : hours < 48 ? `${hours} h` : `${Math.floor(hours / 24)} d ${hours % 24} h`;
    return minutes > 0 ? `in ${text}` : `${text} ago`;
};

export const TimeBar: FC<{
    timeline: number[];
    index: number;
    follow: MapTimeFollow;
    playing: boolean;
    loop: boolean;
    onIndex: (index: number) => void;
    onFollow: (follow: MapTimeFollow) => void;
    onPlaying: (playing: boolean) => void;
    onLoop: (loop: boolean) => void;
}> = ({ timeline, index, follow, playing, loop, onIndex, onFollow, onPlaying, onLoop }) => (
    <Bar role="group" aria-label="Time of the fields">
        <button type="button" aria-label={playing ? "Pause" : "Play"} onClick={() => onPlaying(!playing)} disabled={timeline.length < 2}>
            {playing ? <Pause size={13} /> : <Play size={13} />}
        </button>
        <button
            type="button"
            aria-label="Loop"
            aria-pressed={loop}
            title={loop ? "Playing goes round (press to stop at the last time)" : "Playing stops at the last time (press to go round)"}
            onClick={() => onLoop(!loop)}
            disabled={timeline.length < 2}
        >
            <Repeat size={13} />
        </button>
        <input
            type="range"
            min={0}
            max={Math.max(timeline.length - 1, 0)}
            value={index}
            aria-label="Time"
            onChange={(e) => onIndex(Number(e.target.value))}
        />
        <span style={{ whiteSpace: "nowrap" }} title="The time of the data shown (your clock), and how far it is from now">
            {timeline.length > 0 ? `${timeText(timeline[index])} · ${fromNow(timeline[index], Date.now())}` : ""}
        </span>
        <button type="button" aria-pressed={follow === "live"} title="Follow the clock" onClick={() => onFollow(follow === "live" ? "bar" : "live")}>
            <Radio size={13} /> Live
        </button>
    </Bar>
);

const Menu = styled.div`
    position: absolute;
    right: 50px;
    top: 10px;
    color: #e9ecef;
    font-size: 12px;

    > button {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 5px 8px;
        border: none;
        border-radius: 6px;
        background: rgba(22, 25, 29, 0.82);
        color: inherit;
        cursor: pointer;
        font-size: 12px;
    }
    ul {
        position: absolute;
        right: 0;
        top: calc(100% + 4px);
        min-width: 220px;
        max-height: 60vh;
        overflow: auto;
        margin: 0;
        padding: 6px 0;
        list-style: none;
        border-radius: 8px;
        background: rgba(22, 25, 29, 0.92);
    }
    label {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 4px 10px;
        cursor: pointer;
        white-space: nowrap;
    }
    label:hover {
        background: rgba(255, 255, 255, 0.08);
    }
`;

// the layers of the panel, to show or hide while looking at it (not saved: the editor saves which are hidden)
export const LayerMenu: FC<{ layers: MapLayer[]; onShow: (id: string, shown: boolean) => void }> = ({ layers, onShow }) => {
    const [open, setOpen] = useState(false);
    const box = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!open) return;
        const away = (e: MouseEvent) => {
            if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
        };
        document.addEventListener("mousedown", away);
        return () => document.removeEventListener("mousedown", away);
    }, [open]);
    if (layers.length < 2) return null;
    return (
        <Menu ref={box}>
            <button type="button" aria-expanded={open} aria-haspopup="true" onClick={() => setOpen(!open)}>
                <Layers size={13} /> Layers
            </button>
            {open && (
                <ul aria-label="Layers of the map">
                    {[...layers].reverse().map((l) => (
                        <li key={l.id}>
                            <label>
                                <input type="checkbox" checked={!l.hidden} onChange={(e) => onShow(l.id, e.target.checked)} />
                                {l.title || MAP_LAYER_LABELS[l.type]}
                            </label>
                        </li>
                    ))}
                </ul>
            )}
        </Menu>
    );
};

const FleetBox = styled(Menu)`
    top: 44px;
`;

// The folders of the subassets of a Map panel (fleet.ts): a colour each, shown or hidden while looking
export const FleetLegend: FC<{
    folders: { key: string; color: string; count: number }[];
    hidden: ReadonlySet<string>;
    onShow: (key: string, shown: boolean) => void;
}> = ({ folders, hidden, onShow }) => {
    const [open, setOpen] = useState(false);
    const box = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!open) return;
        const away = (e: MouseEvent) => {
            if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
        };
        document.addEventListener("mousedown", away);
        return () => document.removeEventListener("mousedown", away);
    }, [open]);
    if (folders.length === 0) return null;
    const total = folders.reduce((n, f) => n + f.count, 0);
    return (
        <FleetBox ref={box}>
            <button type="button" aria-expanded={open} aria-haspopup="true" onClick={() => setOpen(!open)}>
                Subassets ({total})
            </button>
            {open && (
                <ul aria-label="Folders of the subassets">
                    {folders.map((f) => (
                        <li key={f.key}>
                            <label>
                                <input type="checkbox" checked={!hidden.has(f.key)} onChange={(e) => onShow(f.key, e.target.checked)} />
                                <span style={{ width: 10, height: 10, borderRadius: 5, background: f.color, display: "inline-block" }} />
                                {f.key === "" ? "Not in a folder" : f.key} ({f.count})
                            </label>
                        </li>
                    ))}
                </ul>
            )}
        </FleetBox>
    );
};

const Legends = styled.div`
    position: absolute;
    left: 10px;
    top: 10px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    pointer-events: none;
`;

const Legend = styled.div`
    padding: 5px 8px;
    border-radius: 6px;
    background: rgba(22, 25, 29, 0.78);
    color: #e9ecef;
    font-size: 11px;
    min-width: 140px;
`;

const scaleNumber = (v: number) => Number(v.toPrecision(4)).toString();

const unitsOf = (s: GeoLayerState): string | undefined => (s.layer.type === "field" && s.layer.units) || s.variable.units;

// the legends of the fields and of the particles coloured by their speed, and the time of the radar's frame shown (radar: ms)
export const FieldLegends: FC<{ states: GeoLayerState[]; radar?: number }> = ({ states, radar }) => {
    const fields = states.filter((s) => !s.layer.hidden && s.layer.colormap && (s.range || s.outside));
    const vectorsOut = states.filter((s) => !s.layer.hidden && !s.layer.colormap && s.outside);
    if (fields.length === 0 && vectorsOut.length === 0 && radar === undefined) return null;
    return (
        <Legends>
            {radar !== undefined && <Legend aria-label="Time of the radar">Radar · {timeText(radar)}</Legend>}
            {fields.map((s) => (
                <Legend key={s.layer.id} aria-label={`Scale of ${s.layer.title || s.variable.name}`}>
                    <div>
                        {s.layer.title || s.variable.name}
                        {unitsOf(s) ? ` (${unitsOf(s)})` : ""}
                    </div>
                    {s.outside || !s.range ? (
                        <div style={{ opacity: 0.75 }}>No data at this time</div>
                    ) : (
                        <>
                            <div
                                style={{
                                    height: 8,
                                    margin: "3px 0",
                                    borderRadius: 2,
                                    background: s.layer.colormap && colormapGradient(s.layer.colormap),
                                }}
                            />
                            <div style={{ display: "flex", justifyContent: "space-between" }}>
                                <span>{scaleNumber(s.range[0])}</span>
                                <span>{scaleNumber(s.range[1])}</span>
                            </div>
                        </>
                    )}
                </Legend>
            ))}
            {vectorsOut.map((s) => (
                <Legend key={s.layer.id} aria-label={`Scale of ${s.layer.title || s.variable.name}`}>
                    <div>{s.layer.title || s.variable.name}</div>
                    <div style={{ opacity: 0.75 }}>No data at this time</div>
                </Legend>
            ))}
        </Legends>
    );
};

const Tip = styled.div<{ $left: boolean }>`
    position: absolute;
    padding: 4px 7px;
    border-radius: 5px;
    background: rgba(22, 25, 29, 0.88);
    color: #f1f3f5;
    font-size: 11px;
    pointer-events: none;
    white-space: nowrap;
    transform: translate(${({ $left }) => ($left ? "calc(-100% - 12px)" : "12px")}, -50%);
`;

// width: that of the map; in its right half the values go to the left of the pointer, so that the edge does not cut them
export const ValueTip: FC<{ at: { x: number; y: number }; lines: string[]; width?: number }> = ({ at, lines, width }) =>
    lines.length === 0 ? null : (
        <Tip $left={!!width && at.x > width / 2} style={{ left: at.x, top: at.y }} role="tooltip">
            {lines.map((l) => (
                <div key={l}>{l}</div>
            ))}
        </Tip>
    );

const SeriesBox = styled.div`
    position: absolute;
    right: 10px;
    bottom: calc(var(--map-foot, 34px) + ${TIME_BAR_HEIGHT + 10}px);
    width: min(320px, calc(100% - 20px));
    padding: 8px 10px;
    border-radius: 8px;
    background: rgba(22, 25, 29, 0.9);
    color: #e9ecef;
    font-size: 11px;

    header {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 4px;
    }
    button {
        background: transparent;
        border: none;
        color: inherit;
        cursor: pointer;
    }
`;

export interface PointSeries {
    lon: number;
    lat: number;
    title: string;
    units?: string;
    times: number[];
    values: number[];
    // the time of the bar
    now?: number;
}

// a series of a point as a small line chart
export const SeriesView: FC<{ series: PointSeries; onClose: () => void }> = ({ series, onClose }) => {
    const [w, h, pad] = [300, 90, 4];
    const finite = series.values.filter(Number.isFinite);
    const [lo, hi] = finite.length ? [Math.min(...finite), Math.max(...finite)] : [0, 1];
    const span = hi - lo || 1;
    const [t0, t1] = [series.times[0], series.times[series.times.length - 1]];
    const x = (t: number) => pad + ((t - t0) / (t1 - t0 || 1)) * (w - 2 * pad);
    const y = (v: number) => h - pad - ((v - lo) / span) * (h - 2 * pad);
    const path = series.values
        .map((v, i) => (Number.isFinite(v) ? `${x(series.times[i]).toFixed(1)},${y(v).toFixed(1)}` : null))
        .filter(Boolean)
        .join(" L ");
    return (
        <SeriesBox role="dialog" aria-label="Series of a point">
            <header>
                <span>
                    {series.title} at {series.lat.toFixed(4)}, {series.lon.toFixed(4)}
                </span>
                <button type="button" aria-label="Close the series" onClick={onClose}>
                    <X size={13} />
                </button>
            </header>
            <svg viewBox={`0 0 ${w} ${h}`} width="100%" height={h} aria-label="Series chart">
                {path && <path d={`M ${path}`} fill="none" stroke="#4dabf7" strokeWidth={1.5} />}
                {series.now !== undefined && <line x1={x(series.now)} x2={x(series.now)} y1={0} y2={h} stroke="#f59f00" strokeWidth={1} />}
            </svg>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span>{timeText(t0)}</span>
                <span>
                    {scaleNumber(lo)} – {scaleNumber(hi)}
                    {series.units ? ` ${series.units}` : ""}
                </span>
                <span>{timeText(t1)}</span>
            </div>
        </SeriesBox>
    );
};
