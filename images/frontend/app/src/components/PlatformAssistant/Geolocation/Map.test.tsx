import { act, render, screen } from "@testing-library/react";
import { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUiStore } from "../../../state/uiStore";
import Map from "./Map";
import { buildMapPlaces, spotsOf } from "./mapPlaces";

const bounds = (x0: number, y0: number, x1: number, y1: number) => [[y0, x0], [y1, x1]];
const plan = {
    type: "FeatureCollection",
    features: [{ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [[[0, 0], [0.01, 0], [0.01, 0.01], [0, 0.01], [0, 0]]] } }],
};
const site = { id: "1", name: "Hall", kind: "building", geoJsonData: plan, outerBounds: bounds(0, 0, 0.01, 0.01), latitude: 0.005, longitude: 0.005 };
const floor = (id: Id, floorNumber: number) => ({ id, buildingId: "1", floorNumber, geoJsonData: plan, outerBounds: site.outerBounds });
const places = buildMapPlaces({
    orgs: [{ id: "1", buildingId: "1" }],
    groups: [{ id: "7", orgId: "1", acronym: "G" }],
    rows: [{ groupId: "7", siteIds: ["1"], mode: "all", places: [] }],
    buildings: [site],
    floors: [floor("10", 0), floor("11", 1)],
    spaces: [],
} as never);
const icon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><path d="M0 0h8v8z"/></svg>';
const asset = (a: object) =>
    ({ id: "5", assetUid: "u5", orgId: "1", groupId: "7", nature: "physical", geolocationMode: "static", description: "Pump", iconSvgString: icon, iconRadio: 1, iconSizeFactor: 1, latitude: 0.005, longitude: 0.005, floorId: null, ...a }) as never;

const show = (props: Partial<ComponentProps<typeof Map>>) => {
    const none = () => undefined;
    const assets = props.assets ?? [asset({})];
    const all = {
        places, own: places.orgs[0], spots: spotsOf(places, assets), allAssets: assets, groups: [], assets, assetsWithMarker: [],
        buildingSelected: null, floorSelected: null, selectPlace: none, spaceSelected: null, selectSpace: none, groupSelected: null,
        assetSelected: null, assetMarkerSelected: false, selectAsset: none, selectAssetMarker: none, initialOuterBounds: site.outerBounds,
        outerBounds: site.outerBounds, setNewOuterBounds: none, resetBuildingSelection: none, digitalTwinsState: [], sensorsState: [], openAsset: () => true,
        ...props,
    };
    return render(<Map {...(all as unknown as ComponentProps<typeof Map>)} />);
};

// (Leaflet adds the layers, and their credits, when the map has been put somewhere: without it nothing is drawn)
const drawn = () => screen.queryByText("OpenStreetMap") !== null;

describe("the map of Geolocation", () => {
    beforeEach(() => {
        useUiStore.getState().reset();
        vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
        vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
    });
    afterEach(() => vi.restoreAllMocks());

    it("is drawn when coming back with a digital twin open, whose asset is in no floor of the site", async () => {
        show({ buildingSelected: site as never, assetSelected: asset({}) });
        await act(async () => undefined);
        expect(drawn()).toBe(true);
    });
    it("is drawn without anything chosen, and with a site", async () => {
        const first = show({});
        await act(async () => undefined);
        expect(drawn()).toBe(true);
        first.unmount();
        show({ buildingSelected: site as never });
        await act(async () => undefined);
        expect(drawn()).toBe(true);
    });
    it("has the marker of an asset fixed out of the sites, made from its icon", async () => {
        const turbine = asset({ latitude: 28, longitude: -15, markerSvgString: "" });
        const { container } = show({ assets: [turbine], assetsWithMarker: [turbine] });
        await act(async () => undefined);
        const markers = [...container.querySelectorAll("img.leaflet-marker-icon")].map((img) => img.getAttribute("src") ?? "");
        expect(markers.filter((src) => src.includes(encodeURIComponent("M197 364 256 512 315 364z")))).toHaveLength(1);
    });
});
