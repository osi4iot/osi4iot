import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { noteChange, useChangesStore } from "./platformChanges";
import { queryClient } from "./queryClient";
import { useFreshSelection } from "./useFreshSelection";

const api = (path: string) => `https://iot.test/admin_api/${path}`;

describe("a change in a layer", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        useChangesStore.setState({ all: 0, orgs: 0 });
        queryClient.clear();
        queryClient.setQueryData(["table", "assets", "assets/user_managed"], []);
    });
    afterEach(() => vi.useRealTimers());
    const outOfDate = () => queryClient.getQueryState(["table", "assets", "assets/user_managed"])?.isInvalidated;
    const after = (method: string, path: string) => {
        noteChange(method, api(path));
        vi.advanceTimersByTime(400);
    };

    it.each([
        ["patch", "account/1"],
        ["post", "organization"],
        ["put", "organization_buildings/4"],
        ["put", "group_places/4/7"],
        ["post", "group/4"],
        ["patch", "group_user_managed/7"],
        ["post", "asset_computed_topic/7/41"],
        ["post", "asset_s3_folder/7"],
        ["patch", "building/3"],
        ["patch", "building_space/3"],
        ["delete", "asset_graph/7/node/nd_1"],
        ["post", "asset_file_done/7/41"],
        ["patch", "digital_twin/7/1"],
        ["delete", "application/global_user/id/3"],
    ])("leaves the tables out of date: %s %s", (method, path) => {
        after(method, path);
        expect(outOfDate()).toBe(true);
        expect(useChangesStore.getState().all).toBe(1);
    });

    it.each([
        ["get", "organizations"],
        ["put", "digital_twin_slide_canvas/7/1"],
        ["put", "viewer_layout/7/1"],
        ["post", "asset_file_part/7/41?path=a"],
        ["post", "measurements_pagination/7"],
        ["post", "auth/update_token"],
    ])("not with what is not of the tables: %s %s", (method, path) => {
        after(method, path);
        expect(outOfDate()).toBe(false);
    });

    it("several changes together are read once, and those of the organizations are told", () => {
        noteChange("delete", api("asset_graph/7/node/nd_1"));
        noteChange("patch", api("organization/4"));
        noteChange("delete", api("asset_graph/7/node/nd_2"));
        vi.advanceTimersByTime(400);
        expect(useChangesStore.getState()).toEqual({ all: 1, orgs: 1 });
    });
});

describe("useFreshSelection", () => {
    type Row = { id: string; name: string };
    const run = (selected: Row | null, first: Row[], then: Row[], read = true) => {
        const set = vi.fn();
        const { rerender } = renderHook(({ rows }) => useFreshSelection(selected, set, rows, read), { initialProps: { rows: first } });
        act(() => rerender({ rows: then }));
        return set;
    };
    const a = { id: "1", name: "a" };

    it("takes the new row, none if it was deleted, and nothing if it is the same", () => {
        expect(run(a, [a], [{ id: "1", name: "b" }])).toHaveBeenCalledExactlyOnceWith({ id: "1", name: "b" });
        expect(run(a, [a], [])).toHaveBeenCalledExactlyOnceWith(null);
        expect(run(a, [a], [{ ...a }])).not.toHaveBeenCalled();
    });
    it("waits for the table to be read", () => expect(run(a, [], [], false)).not.toHaveBeenCalled());
});
