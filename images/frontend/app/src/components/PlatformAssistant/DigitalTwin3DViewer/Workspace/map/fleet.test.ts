import { describe, expect, it } from "vitest";
import { Fleet, STALE_MS, fleetFeatures, folderColors, folderKey, trimTrails, withLivePosition } from "./fleet";
import { colouredIcon, iconName } from "./fleetIcons";
import { fleetAssetOf, subjectsOf } from "./fleetApi";
import { assetsData } from "./mapOverlays";
import { sanitizeMap } from "./mapPanel";

const now = Date.parse("2026-12-24T12:00:00Z");
const fleet: Fleet = {
    assets: [
        { assetUid: "t1", name: "Taxi 0123", path: ["North", "Electric"], base: { lon: -0.37, lat: 39.47 }, position: { lon: -0.38, lat: 39.48, at: now - 60_000 } },
        { assetUid: "t2", name: "Taxi 0789", path: [], base: { lon: -0.37, lat: 39.47 }, position: null },
        { assetUid: "t3", name: "Taxi 0999", path: ["South"], base: { lon: 0, lat: 0 }, position: { lon: -0.36, lat: 39.46, at: now - STALE_MS - 1 } },
    ],
    trails: { t1: [[-0.385, 39.485, now - 120_000], [-0.382, 39.482, now - 90_000]] },
};

describe("the subassets on a Map panel", () => {
    it("gives each folder a colour, the layer's to those at the top", () => {
        const colors = folderColors(fleet, "#123456");
        expect([...colors.keys()]).toEqual(["", "North / Electric", "South"]);
        expect(colors.get("")).toBe("#123456");
        expect(colors.get("North / Electric")).not.toBe(colors.get("South"));
        expect(folderKey(["North", "Electric"])).toBe("North / Electric");
    });

    it("draws each one where it is, at its base while it has no position, dimmed when quiet", () => {
        const features = fleetFeatures(fleet, "#123456", new Set(), now, false);
        const points = features.filter((f) => f.properties?.kind === "fleet");
        expect(points.map((f) => f.properties?.text)).toEqual(["Taxi 0123", "Taxi 0789", "Taxi 0999"]);
        expect(points.map((f) => f.properties?.stale)).toEqual([false, true, true]);
        expect((points[1].geometry as { coordinates: number[] }).coordinates).toEqual([-0.37, 39.47]);
        // the base of the taxi away from it; none for the one at its base nor for the one without a base
        expect(features.filter((f) => f.properties?.kind === "base")).toHaveLength(1);
        expect(features.some((f) => f.properties?.kind === "trail")).toBe(false);
    });

    it("leaves out the folders hidden and draws the trails up to the live position", () => {
        const features = fleetFeatures(fleet, "#123456", new Set(["South"]), now, true);
        expect(features.some((f) => f.properties?.text === "Taxi 0999")).toBe(false);
        const trail = features.find((f) => f.properties?.kind === "trail");
        expect((trail?.geometry as { coordinates: number[][] }).coordinates).toEqual([[-0.385, 39.485], [-0.382, 39.482], [-0.38, 39.48]]);
    });

    it("moves with the live positions and forgets the old points of the trails", () => {
        const moved = withLivePosition(fleet, "t2", -0.39, 39.49, now, true);
        expect(moved.assets[1].position).toEqual({ lon: -0.39, lat: 39.49, at: now });
        expect(moved.trails.t2).toEqual([[-0.39, 39.49, now]]);
        expect(withLivePosition(fleet, "nobody", 1, 1, now, true)).toBe(fleet);
        expect(trimTrails(fleet, 0.025, now).trails.t1).toEqual([[-0.382, 39.482, now - 90_000]]);
    });

    it("gives each one its icon once its picture is ready; without it, a point", () => {
        const car = "<svg><path d='M0 0h1'/></svg>";
        const truck = "<svg><path d='M0 0h2'/></svg>";
        const withIcons: Fleet = { ...fleet, assets: fleet.assets.map((a, i) => ({ ...a, icon: [car, truck, car][i] })) };
        const iconsOf = (ready?: Set<string>) =>
            fleetFeatures(withIcons, "#123456", new Set(), now, false, ready)
                .filter((f) => f.properties?.kind === "fleet")
                .map((f) => f.properties?.icon);
        expect(iconsOf()).toEqual([undefined, undefined, undefined]);
        expect(iconsOf(new Set([iconName(car)]))).toEqual([colouredIcon(iconName(car), "#2f7cf6"), undefined, colouredIcon(iconName(car), "#e8590c")]);
        expect(iconName(car)).not.toBe(iconName(truck));
    });

    it("reads the subassets as admin_api gives them", () => {
        const row = {
            assetUid: "t1",
            description: "Taxi 0123",
            iconSvgString: "<svg/>",
            path: ["North"],
            longitude: -0.37,
            latitude: 39.47,
            position: { latitude: 39.48, longitude: -0.38, at: "2026-12-24T11:59:00Z" },
            natsSubjects: ["dev2pdb.Group_g.Topic_a"],
        };
        expect(fleetAssetOf(row)).toEqual({
            assetUid: "t1",
            name: "Taxi 0123",
            icon: "<svg/>",
            path: ["North"],
            base: { lon: -0.37, lat: 39.47 },
            position: { lon: -0.38, lat: 39.48, at: now - 60_000 },
        });
        expect(subjectsOf([row])).toEqual({ "dev2pdb.Group_g.Topic_a": "t1" });
    });

    it("is a layer of assets with the scope subassets and its trail", () => {
        const options = sanitizeMap({
            theme: "light",
            view: { center: [0, 0], zoom: 3, bearing: 0, pitch: 0 },
            layers: [{ id: "assets-1", type: "assets", scope: "subassets", color: "#123456", trailHours: 6 }],
        });
        const layer = options?.layers[0];
        expect(layer).toMatchObject({ type: "assets", scope: "subassets", trailHours: 6 });
        if (layer?.type !== "assets") throw new Error("not assets");
        const data = assetsData([{ name: "Taxis", lon: -0.37, lat: 39.47, twin: true }], layer, { fleet, hidden: new Set(), now });
        expect(data.features.filter((f) => f.properties?.kind === "fleet")).toHaveLength(3);
        expect(data.features.filter((f) => f.properties?.kind === "asset")).toHaveLength(1);
    });
});

describe("the positions the pipelines write in the states", () => {
    it("moves only the subassets whose kept position is newer", async () => {
        const { withKeptPositions } = await import("./fleetApi");
        const row = (assetUid: string, at: string) => ({
            assetUid,
            description: assetUid,
            longitude: -0.37,
            latitude: 39.47,
            position: { latitude: 39.5, longitude: -0.4, at },
        });
        const next = withKeptPositions(fleet, [row("t1", "2026-12-24T11:58:00Z"), row("t2", "2026-12-24T12:00:00Z")], true);
        expect(next.assets[0]).toBe(fleet.assets[0]);
        expect(next.assets[1].position).toEqual({ lon: -0.4, lat: 39.5, at: now });
        expect(next.trails.t2).toEqual([[-0.4, 39.5, now]]);
    });
});
