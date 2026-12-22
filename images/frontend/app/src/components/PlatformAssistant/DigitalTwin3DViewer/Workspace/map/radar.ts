// The weather radar of RainViewer (docs/mapas.md §5.2, M3): the composite of the radars of the world, the past 2 hours
// every 10 minutes, as tiles (https://www.rainviewer.com/api/weather-maps-api.html). Free without a key, with its
// attribution; since 2025 only to zoom 7 (some 1.2 km a pixel, which MapLibre enlarges beyond) and one colour scheme.
// The list of frames is read by the browser (it allows any origin) at most every 5 minutes and shared by the panels.
import { useEffect, useState } from "react";

export const RAINVIEWER_MAPS = "https://api.rainviewer.com/public/weather-maps.json";
export const RAINVIEWER_ATTRIBUTION = '<a href="https://www.rainviewer.com" target="_blank" rel="noopener">Weather data by RainViewer</a>';
export const RADAR_MAX_ZOOM = 7;
const REFRESH_MS = 5 * 60_000;
// a frame stands for the 10 minutes around it
const FRAME_MS = 10 * 60_000;

export interface RadarFrame {
    // ms
    time: number;
    path: string;
}

export interface RadarFrames {
    host: string;
    frames: RadarFrame[];
}

// the frames of an answer, in order; null when it is not one
export const radarFramesOf = (raw: unknown): RadarFrames | null => {
    const data = raw as { host?: unknown; radar?: { past?: unknown; nowcast?: unknown } } | null;
    if (!data || typeof data.host !== "string" || !/^https:\/\/[A-Za-z0-9.-]+$/.test(data.host)) return null;
    const list = [...(Array.isArray(data.radar?.past) ? data.radar!.past : []), ...(Array.isArray(data.radar?.nowcast) ? (data.radar!.nowcast as unknown[]) : [])];
    const frames = list
        .map((f) => f as { time?: unknown; path?: unknown })
        .filter((f) => typeof f.time === "number" && typeof f.path === "string" && /^\/v2\/radar\/[A-Za-z0-9]+$/.test(f.path))
        .map((f) => ({ time: (f.time as number) * 1000, path: f.path as string }))
        .sort((a, b) => a.time - b.time);
    return frames.length ? { host: data.host, frames } : null;
};

// the frame of a time: the nearest when it is within the frames (and 10 minutes around), else the last one
export const radarFrameAt = (frames: RadarFrame[], time: number | undefined): RadarFrame | undefined => {
    if (!frames.length) return undefined;
    const last = frames[frames.length - 1];
    if (time === undefined || time < frames[0].time - FRAME_MS || time > last.time + FRAME_MS) return last;
    return frames.reduce((best, f) => (Math.abs(f.time - time) < Math.abs(best.time - time) ? f : best), frames[0]);
};

export const radarTileUrl = (host: string, frame: RadarFrame, smooth: boolean, snow: boolean): string =>
    `${host}${frame.path}/256/{z}/{x}/{y}/2/${smooth ? 1 : 0}_${snow ? 1 : 0}.png`;

// --- the frames, shared ----------------------------------------------------------------------------------------------

let shared: { at: number; value: Promise<RadarFrames | null> } | null = null;
const listeners = new Set<(frames: RadarFrames | null) => void>();

const readFrames = (fetcher: typeof fetch = fetch): Promise<RadarFrames | null> => {
    if (shared && Date.now() - shared.at < REFRESH_MS) return shared.value;
    const value = fetcher(RAINVIEWER_MAPS)
        .then((r) => (r.ok ? r.json() : null))
        .then(radarFramesOf)
        .catch(() => null);
    shared = { at: Date.now(), value };
    value.then((frames) => listeners.forEach((l) => l(frames)));
    return value;
};

// for the tests
export const forgetRadarFrames = () => {
    shared = null;
};

// the frames while a panel has a radar layer, read again every 5 minutes
export const useRadarFrames = (enabled: boolean): RadarFrames | null => {
    const [frames, setFrames] = useState<RadarFrames | null>(null);
    useEffect(() => {
        if (!enabled) return;
        let live = true;
        const set = (value: RadarFrames | null) => live && value && setFrames(value);
        listeners.add(set);
        readFrames().then(set);
        const timer = setInterval(() => readFrames(), REFRESH_MS);
        return () => {
            live = false;
            listeners.delete(set);
            clearInterval(timer);
        };
    }, [enabled]);
    return enabled ? frames : null;
};
