// The style of a Map panel: the base map of Protomaps (@protomaps/basemaps: its layers for the vector tiles of a
// PMTiles archive), with the fonts and icons that the frontend serves (public/map, fetch_map_assets.sh).
//
// The archive is read by MapLibre through the protocol pmtiles:// with a source of its own for each base map: its key
// does not change when the presigned URL does (it is renewed every few minutes), so the map is not loaded again.
import { layers, namedFlavor } from "@protomaps/basemaps";
import type { StyleSpecification } from "maplibre-gl";
import { FetchSource, PMTiles, Protocol, type RangeResponse, type Source } from "pmtiles";
import type { MapTheme } from "./mapPanel";
import type { BaseMap } from "./baseMapsApi";

export const BASE_SOURCE = "protomaps";
const assets = () => `${window.location.origin}/map`;

// the URL of each base map now, by name
const currentUrls = new Map<string, string>();

class SignedSource implements Source {
    constructor(private readonly name: string) {}
    getKey() {
        return `basemap-${this.name}`;
    }
    getBytes(offset: number, length: number, signal?: AbortSignal, etag?: string): Promise<RangeResponse> {
        const url = currentUrls.get(this.name);
        if (!url) return Promise.reject(new Error(`The base map ${this.name} has no address`));
        return new FetchSource(url).getBytes(offset, length, signal, etag);
    }
}

let protocol: Protocol | null = null;
const added = new Set<string>();

// the protocol pmtiles:// of MapLibre, once
export const pmtilesProtocol = (): Protocol => {
    if (!protocol) protocol = new Protocol({ metadata: false });
    return protocol;
};

// the address of a base map for its source (pmtiles://basemap-<name>), with its URL of now
export const baseMapSourceUrl = (map: BaseMap): string => {
    currentUrls.set(map.name, map.url);
    const source = new SignedSource(map.name);
    if (!added.has(map.name)) {
        pmtilesProtocol().add(new PMTiles(source));
        added.add(map.name);
    }
    return `pmtiles://${source.getKey()}`;
};

export const BACKGROUND: Record<MapTheme, string> = { light: "#eef0f2", dark: "#1f2328" };

export const mapStyle = (map: BaseMap | undefined, theme: MapTheme): StyleSpecification => ({
    version: 8,
    glyphs: `${assets()}/fonts/{fontstack}/{range}.pbf`,
    sprite: `${assets()}/sprites/v4/${theme}`,
    sources: map
        ? {
              [BASE_SOURCE]: {
                  type: "vector",
                  url: baseMapSourceUrl(map),
                  attribution: map.attribution || '<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap</a>',
              },
          }
        : {},
    layers: map
        ? (layers(BASE_SOURCE, namedFlavor(theme), { lang: "en" }) as StyleSpecification["layers"])
        : [{ id: "background", type: "background", paint: { "background-color": BACKGROUND[theme] } }],
});

// the font of the labels of the layers (one that public/map has)
export const LABEL_FONT = ["Noto Sans Regular"];
