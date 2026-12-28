import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const http = { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() };
vi.mock("../../../tools/axiosIntance", () => ({ getAxiosInstance: () => http }));
const auth = { accessToken: "a", refreshToken: "r" };
const dispatch = vi.fn();
vi.mock("../../../contexts/authContext", () => ({ useAuthState: () => auth, useAuthDispatch: () => dispatch, logout: vi.fn() }));
const plan = { type: "FeatureCollection", features: [{}] };
const tables: Record<string, unknown[]> = {
    buildings: [
        { id: "1", name: "Main hall", kind: "building" },
        { id: "2", name: "Yard", kind: "land" },
        { id: "3", name: "Of others", kind: "building" },
    ],
    floors: [
        { id: "10", buildingId: "1", floorNumber: 0, name: "Ground", geoJsonData: plan },
        { id: "20", buildingId: "2", floorNumber: 0, name: null, geoJsonData: plan },
    ],
    spaces: [
        { id: "100", floorId: "10", buildingId: "1", name: "Lab", featureIndex: 1 },
        { id: "101", floorId: "10", buildingId: "1", name: "Store", featureIndex: 2 },
    ],
};
const groups = [{ id: "7", orgId: "1", name: "G", acronym: "G" }];
vi.mock("../../../state", () => ({ useTable: (name: string) => tables[name] ?? [], reloadTable: vi.fn() }));
vi.mock("react-toastify", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
vi.mock("../Utils/FloorPlan", () => ({
    default: (p: { spaces: { id: Id; name: string }[]; selected: Set<Id>; onSelect?: (id: Id) => void }) => (
        <>
            {p.spaces.map((s) => (
                <button type="button" key={s.id} onClick={() => p.onSelect?.(s.id)}>{`${s.name} ${p.selected.has(s.id) ? "in" : "out"}`}</button>
            ))}
        </>
    ),
}));
vi.mock("../../../contexts/groupsOptions", () => ({
    setGroupsOptionToShow: vi.fn(),
    useGroupsDispatch: () => dispatch,
    useGroupIdToEdit: () => 7,
    useGroupRowIndexToEdit: () => 0,
    useGroupInputData: () => input,
}));
const input = {
    name: "G", acronym: "G", telegramInvitationLink: "https://t.me/x", telegramChatId: "1",
    natsAccessControl: "Pub & Sub", llmEnabled: false, gpuUsageEnabled: false, timezone: "",
};

import GroupPlacesField from "./GroupPlacesField";
import EditGroup from "./EditGroup";
import { GroupPlaces } from "./groupPlacesModel";

const urlOf = (call: unknown[]) => String(call[0]).split("/admin_api/")[1];
beforeEach(() => {
    Object.values(http).forEach((f) => f.mockReset());
    http.get.mockImplementation(async (url: string) =>
        String(url).includes("group_places") ? { data: { mode: "restricted", places: [{ spaceId: "100" }] } } : { data: { buildingIds: ["1", "2"], mainBuildingId: "1" } },
    );
});

describe("the Places field", () => {
    it("shows the sites of the organization and chooses in the tree and on the plan", async () => {
        const seen = vi.fn();
        const Form = () => {
            const [value, setValue] = useState<GroupPlaces>({ mode: "all", places: [] });
            seen(value);
            return <GroupPlacesField orgId="1" value={value} onChange={setValue} />;
        };
        await act(async () => void render(<Form />));
        // with all of them the plan is only seen
        fireEvent.click(screen.getByText("Lab in"));
        expect(seen).toHaveBeenLastCalledWith({ mode: "all", places: [] });
        fireEvent.click(screen.getByLabelText("Only these"));
        expect(screen.queryByText("Of others")).toBeNull();
        expect(screen.getByText("Choose at least one site, floor or space")).toBeTruthy();
        fireEvent.click(screen.getByText("Lab out"));
        expect(seen).toHaveBeenLastCalledWith({ mode: "restricted", places: [{ spaceId: "100" }] });
        expect((screen.getByLabelText("Main hall") as HTMLInputElement).indeterminate).toBe(true);
        fireEvent.click(screen.getByLabelText("Yard"));
        expect(seen).toHaveBeenLastCalledWith({ mode: "restricted", places: [{ spaceId: "100" }, { buildingId: "2" }] });
        // the plan of a land without spaces does not hide the other
        fireEvent.click(screen.getByText("Lab in"));
        expect(seen).toHaveBeenLastCalledWith({ mode: "restricted", places: [{ buildingId: "2" }] });
    });
});

describe("the form of a group", () => {
    const open = async () => {
        await act(async () => void render(<EditGroup groups={groups as never} orgsManagedTable={[{ id: "1", acronym: "O" }] as never} backToTable={vi.fn()} refreshGroups={vi.fn()} />));
    };
    const submit = () => act(async () => void fireEvent.submit(document.querySelector("form")!));

    it("saves its places first, and asks when some asset would be left without one", async () => {
        await open();
        fireEvent.click(screen.getByText("Lab in"));
        fireEvent.click(screen.getByText("Store out"));
        http.put.mockRejectedValueOnce({ response: { status: 409, data: { message: "These assets would be left without a place: Pump" } } });
        await submit();
        expect(http.patch).not.toHaveBeenCalled();
        expect(screen.getByRole("alert").textContent).toContain("Pump");
        fireEvent.click(screen.getByLabelText(/Save anyway/));
        http.put.mockResolvedValue({ data: {} });
        http.patch.mockResolvedValue({ data: { message: "ok" } });
        await submit();
        expect(urlOf(http.put.mock.calls[1])).toBe("group_places/1/7");
        expect(http.put.mock.calls[1][1]).toEqual({ mode: "restricted", places: [{ spaceId: "101" }], confirm: true });
        expect(urlOf(http.patch.mock.calls[0])).toBe("group/1/id/7");
        expect(http.patch.mock.calls[0][1]).not.toHaveProperty("floorNumber");
    });
    it("does not touch them when they have not changed", async () => {
        await open();
        http.patch.mockResolvedValue({ data: { message: "ok" } });
        await submit();
        expect(http.put).not.toHaveBeenCalled();
        expect(http.patch).toHaveBeenCalledTimes(1);
    });
});
