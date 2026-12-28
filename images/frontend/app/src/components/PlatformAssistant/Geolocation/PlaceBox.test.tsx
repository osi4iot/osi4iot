import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useUiStore } from "../../../state/uiStore";
import PlaceBox from "./PlaceBox";

const floor = (id: Id, buildingId: Id, floorNumber: number, spaces: object[] = []) => ({
    site: { id: buildingId },
    floor: { id, buildingId, floorNumber },
    whole: true,
    spaces,
});
const hall = { id: "1", name: "Hall", kind: "building" };
const yard = { id: "2", name: "Yard", kind: "land" };
const own = {
    org: { id: "1" },
    sites: [hall, yard],
    floors: [floor("10", "1", 0, [{ id: "100", name: "Lab" }, { id: "101", name: "Store" }]), floor("11", "1", 1), floor("20", "2", 0)],
};
const assets = [
    { id: "5", description: "Pump", assetUid: "p" },
    { id: "6", description: "Fan", assetUid: "f" },
];
const spots = { 5: { siteId: "1", floorId: "10", spaceId: "100" }, 6: { siteId: "1", floorId: "10", spaceId: "101" } };

const show = (chosen: object = {}) => {
    const calls = { selectPlace: vi.fn(), selectSpace: vi.fn(), selectAsset: vi.fn() };
    const props = { own, spots, assets, statusOf: (test: (a: object) => boolean) => (test(assets[0]) ? "alerting" : "ok"), site: null, floor: null, spaceId: null, asset: null, ...calls, ...chosen };
    render(<PlaceBox {...(props as never as Parameters<typeof PlaceBox>[0])} />);
    return calls;
};
const fields = () => screen.getAllByRole("combobox").map((f) => (f.closest("label") as HTMLElement).querySelector("span")!.textContent);
const options = (name: string) => [...(screen.getByRole("combobox", { name }) as HTMLSelectElement).options].map((o) => o.text);

describe("the place on the map", () => {
    afterEach(() => useUiStore.getState().reset());

    it("asks for each thing when the one before is chosen, with its state", () => {
        const { selectPlace } = show();
        expect(fields()).toEqual(["Site"]);
        expect(options("Site")).toEqual(["All the sites", "Hall (alerting)", "Yard"]);
        // a land has one floor: it enters in it
        fireEvent.change(screen.getByRole("combobox", { name: "Site" }), { target: { value: "2" } });
        expect(selectPlace).toHaveBeenLastCalledWith(yard, own.floors[2].floor);
        fireEvent.change(screen.getByRole("combobox", { name: "Site" }), { target: { value: "1" } });
        expect(selectPlace).toHaveBeenLastCalledWith(hall, null);
    });

    it("gives the assets of the floor or of the space", () => {
        const { selectSpace } = show({ site: hall, floor: own.floors[0].floor });
        expect(fields()).toEqual(["Site", "Floor", "Space", "Asset"]);
        expect(options("Asset")).toEqual(["Choose an asset", "Pump (alerting)", "Fan"]);
        fireEvent.change(screen.getByRole("combobox", { name: "Space" }), { target: { value: "101" } });
        expect(selectSpace).toHaveBeenCalledWith("101");
    });

    it("with a space, only its assets", () => {
        const { selectAsset } = show({ site: hall, floor: own.floors[0].floor, spaceId: "101" });
        expect(options("Asset")).toEqual(["Choose an asset", "Fan"]);
        fireEvent.change(screen.getByRole("combobox", { name: "Asset" }), { target: { value: "6" } });
        expect(selectAsset).toHaveBeenCalledWith(assets[1]);
    });

    it("a land says neither floor nor spaces", () => {
        show({ site: yard, floor: own.floors[2].floor });
        expect(fields()).toEqual(["Site", "Asset"]);
    });

    it("folds in a button that says where it is", () => {
        show({ site: hall, floor: own.floors[0].floor, spaceId: "100" });
        fireEvent.click(screen.getByRole("button", { name: "Fold" }));
        expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Lab" })).toHaveAttribute("aria-expanded", "false");
    });
});
