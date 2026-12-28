import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const http = { get: vi.fn(), post: vi.fn(), delete: vi.fn() };
vi.mock("../../../tools/axiosIntance", () => ({ getAxiosInstance: () => http }));
const auth = { accessToken: "a", refreshToken: "r" };
const dispatch = vi.fn();
vi.mock("../../../contexts/authContext", () => ({ useAuthState: () => auth, useAuthDispatch: () => dispatch, logout: vi.fn() }));
const outline = { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [[[2.1, 41], [2.2, 41], [2.2, 41.1], [2.1, 41]]] } }] };
const sites = [
    { id: 5, accountId: "2", name: "Hall", latitude: 41.05, longitude: 2.15, geoJsonData: outline },
    { id: 6, accountId: "3", name: "Other", latitude: 0, longitude: 0, geoJsonData: outline },
];
vi.mock("../../../state", async () => {
    const { usePersistentState, useUiStore } = await vi.importActual<typeof import("../../../state/uiStore")>("../../../state/uiStore");
    return { usePersistentState, useUiStore, useTable: () => sites };
});
vi.mock("react-toastify", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("../../Tools/DeleteModal", () => ({ default: (_t: string, _q: string, _c: string, action: (hide: () => void) => void) => [() => action(() => {})] }));

import { useUiStore } from "../../../state/uiStore";
import type { IAccount } from "./accountModel";
import { AccountBaseMap, BOX, boxAround, boxOf, mapSchema, progressText, tilesOf } from "./baseMapsModel";
import MapsContainer from "./MapsContainer";

const account = (id: Id, name: string, isMain = false): IAccount => ({
    id, accountUid: `u${id}`, name, acronym: name, isMain, numOrganizations: 1, numSites: 1, numUsers: 1, created: "",
});
const accounts = [account("1", "Main", true), account("2", "Acme"), account("3", "Beta")];
const made: AccountBaseMap = { name: "site", bounds: [2.1, 41, 2.2, 41.1], maxZoom: 15, map: { bytes: 12e6, tiles: 90, created: "2026-12-28T08:00:00Z" }, job: null };
const running: AccountBaseMap = { ...made, name: "new", map: null, job: { status: "running", requested: "2026-12-28T09:00:00Z", stage: "tiles", done: 25, total: 100e6 } };
running.job!.done = 25e6;
const failed: AccountBaseMap = { ...made, name: "bad", map: null, job: { status: "failed", requested: "2026-12-28T09:00:00Z", error: "no Internet" } };
const urlOf = (f: ReturnType<typeof vi.fn>) => String(f.mock.calls.at(-1)?.[0]).split("/admin_api/")[1];
const answer = (...maps: AccountBaseMap[]) => http.get.mockResolvedValue({ data: maps });
const show = () => act(async () => void render(<MapsContainer accounts={accounts} />));

beforeEach(() => {
    useUiStore.getState().reset();
    Object.values(http).forEach((f) => f.mockReset().mockResolvedValue({ data: { message: "ok" } }));
});
afterEach(() => vi.useRealTimers());

describe("the maps of an account", () => {
    it("are those of the account chosen, never of the main one", async () => {
        answer(made);
        await show();
        expect(urlOf(http.get)).toBe("account/2/base_maps");
        expect(screen.getByText("12.0 MB")).toBeInTheDocument();
        const chooser = screen.getByLabelText("Account") as HTMLSelectElement;
        expect([...chooser.options].map((o) => o.text)).toEqual(["Acme", "Beta"]);
        await act(async () => void fireEvent.change(chooser, { target: { value: "3" } }));
        expect(urlOf(http.get)).toBe("account/3/base_maps");
    });
    it("are read again while one is being made", async () => {
        vi.useFakeTimers();
        answer(running);
        await show();
        expect(screen.getByText("Downloading: 25 % of 100.0 MB")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /Update|again/ })).toBeNull();
        answer({ ...made, name: "new" });
        await act(async () => void (await vi.advanceTimersByTimeAsync(5000)));
        expect(screen.getByText("Ready")).toBeInTheDocument();
        const reads = http.get.mock.calls.length;
        await act(async () => void (await vi.advanceTimersByTimeAsync(20000)));
        expect(http.get.mock.calls.length).toBe(reads);
    });
    it("are not read again and again when they cannot be", async () => {
        vi.useFakeTimers();
        http.get.mockRejectedValue({ response: { status: 400, data: {} }, message: "Request failed" });
        await show();
        await act(async () => void (await vi.advanceTimersByTimeAsync(20000)));
        expect(http.get).toHaveBeenCalledTimes(1);
    });
    it("say why one failed, which is asked for again or deleted", async () => {
        answer(failed);
        await show();
        expect(screen.getByText("no Internet")).toBeInTheDocument();
        await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Try again" })));
        expect(urlOf(http.post)).toBe("account/2/base_maps");
        expect(http.post.mock.calls[0][1]).toEqual({ name: "bad", bounds: made.bounds, maxZoom: 15, replace: true });
        await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Delete" })));
        expect(urlOf(http.delete)).toBe("account/2/base_map/bad");
    });
    it("are asked for around a site of the account", async () => {
        answer();
        await show();
        fireEvent.click(screen.getByRole("button", { name: "New map" }));
        await act(async () => void fireEvent.change(document.querySelector("input[name=name]")!, { target: { value: "plant" } }));
        expect(screen.getByText(/km, .* tiles/)).toBeInTheDocument();
        await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Submit" })));
        expect(http.post.mock.calls[0][1]).toEqual({ name: "plant", bounds: boxAround(sites[0] as never, 2), maxZoom: 15 });
    });
});

describe("the box of a map", () => {
    it("goes around the outline of the site with its margin", () => {
        const [west, south, east, north] = boxAround(sites[0] as never, 11.132);
        expect(south).toBeCloseTo(40.9, 4);
        expect(north).toBeCloseTo(41.2, 4);
        expect(2.1 - west).toBeCloseTo(0.1 / Math.cos((41.05 * Math.PI) / 180), 3);
        expect(east - 2.2).toBeCloseTo(2.1 - west, 4);
    });
    it("is written as west, south, east, north", () => {
        expect(boxOf("-0.45, 39.42,-0.33,39.51")).toEqual([-0.45, 39.42, -0.33, 39.51]);
        for (const bad of ["", "1,2,3", "2,41,1,42", "1,,2,3", "a,1,2,3", "1,41,2,90"]) expect(boxOf(bad)).toBeNull();
    });
    it("counts its tiles as the calculation does", () => {
        expect(tilesOf([-180, -85, 180, 85], 2)).toBe(1 + 4 + 16);
        expect(tilesOf([2.21, 41.4, 2.24, 41.42], 15)).toBe(31); // (those of the real map)
    });
    it("is checked with the rest of what is asked", () => {
        const schema = mapSchema(["site"]);
        const input = { name: "a", area: 5, margin: 2, box: "", maxZoom: 15 };
        expect(schema.isValidSync(input)).toBe(true);
        for (const bad of [{ name: "site" }, { name: "A b" }, { margin: "" }, { margin: -1 }, { maxZoom: 16 }, { area: BOX }]) expect(schema.isValidSync({ ...input, ...bad })).toBe(false);
        expect(schema.isValidSync({ ...input, area: BOX, margin: "", box: "1,41,2,42" })).toBe(true);
    });
    it("says how it goes", () => {
        expect(progressText(made)).toBeNull();
        expect(progressText({ ...running, job: { status: "queued", requested: "" } })).toBe("Waiting for its turn");
    });
});
