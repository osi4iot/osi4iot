import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const http = { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() };
vi.mock("../../../tools/axiosIntance", () => ({ getAxiosInstance: () => http }));
const auth = { accessToken: "a", refreshToken: "r" };
const dispatch = vi.fn();
vi.mock("../../../contexts/authContext", () => ({ useAuthState: () => auth, useAuthDispatch: () => dispatch, logout: vi.fn() }));
const reloadTable = vi.fn();
const outline = { type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [] } }] };
const NONE: unknown[] = [];
const ONE_CUSTOMER = [{ id: 9, name: "Main", isMain: true }, { id: 1, name: "Umbrella" }];
const tables: Record<string, unknown[]> = {
    accounts: ONE_CUSTOMER,
    buildings: [
        { id: 1, accountId: 1, name: "Main hall", kind: "building", address: "", city: "Barcelona", geoJsonData: outline },
        { id: 2, accountId: 2, name: "Yard", kind: "land", geoJsonData: outline },
    ],
    floors: [
        { id: 10, buildingId: 1, floorNumber: 0, name: "Ground", geoJsonData: outline },
        { id: 20, buildingId: 2, floorNumber: 0, name: null, geoJsonData: outline },
    ],
    spaces: [
        { id: 5, floorId: 10, buildingId: 1, name: "Space 1", featureIndex: 1 },
        { id: 6, floorId: 20, buildingId: 2, name: "Plot 1", featureIndex: 1 },
    ],
};
vi.mock("../../../state", async () => {
    const { usePersistentState } = await vi.importActual<typeof import("../../../state/uiStore")>("../../../state/uiStore");
    return { usePersistentState, useTable: (name: string) => tables[name] ?? NONE, reloadTable: (...a: unknown[]) => reloadTable(...a) };
});
vi.mock("react-toastify", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));
vi.mock("../Utils/FloorPlan", () => ({
    default: (p: { spaces: { id: number; name: string }[]; onSelect: (id: number) => void }) => (
        <div data-testid="plan">
            {p.spaces.map((s) => (
                <button key={s.id} onClick={() => p.onSelect(s.id)}>{`on plan ${s.name}`}</button>
            ))}
        </div>
    ),
}));
const picked = vi.fn();
vi.mock("../../../tools/useFilePicker", () => ({ pickLocalFiles: () => picked() }));

import { useUiStore } from "../../../state/uiStore";
import SitesContainer from "./SitesContainer";
import OrgSitesField from "./OrgSitesField";

const pick = async (button: string) => {
    picked.mockResolvedValue([{ name: "new.geojson", lastModified: 0, text: async () => JSON.stringify(outline) }]);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: button })));
};
const refused = (status: number, message: string) => Promise.reject({ response: { status, data: { message } } });
const urlOf = (f: ReturnType<typeof vi.fn>) => String(f.mock.calls.at(-1)?.[0]).split("/admin_api/")[1];

beforeEach(() => {
    Object.values(http).forEach((f) => f.mockReset());
    reloadTable.mockReset();
    http.get.mockResolvedValue({ data: [{ orgId: 1, orgName: "EEBE", buildingIds: [1, 2], mainBuildingId: 1 }] });
});

describe("the Sites page", () => {
    it("shows a site, its organizations and the spaces of its floor", async () => {
        render(<SitesContainer />);
        expect(await screen.findByText("EEBE (main site)")).toBeTruthy();
        fireEvent.click(screen.getByText("Floor 0 · Ground"));
        expect(screen.getByText("on plan Space 1")).toBeTruthy();
        // a land has its spaces without choosing a floor
        fireEvent.click(screen.getByText("Yard"));
        expect(screen.getByDisplayValue("Plot 1")).toBeTruthy();
        expect(screen.queryByRole("button", { name: "New floor" })).toBeNull();
    });
    it("renames a space chosen on the plan, once, and leaves its name if it is refused", async () => {
        render(<SitesContainer />);
        fireEvent.click(screen.getByText("Floor 0 · Ground"));
        fireEvent.click(screen.getByText("on plan Space 1"));
        const input = screen.getByDisplayValue("Space 1");
        expect(document.activeElement).toBe(input);
        http.patch.mockReturnValueOnce(refused(409, "The floor already has a space"));
        fireEvent.change(input, { target: { value: "Lab" } });
        await act(async () => fireEvent.keyDown(input, { key: "Enter" }));
        expect(screen.getByDisplayValue("Space 1")).toBeTruthy();
        http.patch.mockResolvedValue({ data: {} });
        fireEvent.change(input, { target: { value: "Lab 2" } });
        await act(async () => {
            fireEvent.keyDown(input, { key: "Enter" });
            fireEvent.blur(input);
        });
        expect(http.patch).toHaveBeenCalledTimes(2);
        expect(urlOf(http.patch)).toBe("building_space/5");
        expect(http.patch.mock.calls[1][1]).toEqual({ name: "Lab 2" });
        expect(reloadTable).toHaveBeenCalledWith("spaces");
    });
    it("says what a file changes before uploading it, and asks to confirm what is in use", async () => {
        render(<SitesContainer />);
        fireEvent.click(screen.getByText("Floor 0 · Ground"));
        fireEvent.click(screen.getByRole("button", { name: "New file" }));
        http.post.mockResolvedValue({
            data: { floors: [{ floorNumber: 0, isNew: false, kept: [], added: [], removed: [{ name: "Space 1", groups: ["G"], assets: [] }] }] },
        });
        await pick("Choose the GeoJSON file");
        expect(urlOf(http.post)).toBe("building_geojson/1/check");
        expect(http.post.mock.calls[0][1]).toMatchObject({ floorNumber: 0 });
        expect(screen.getByText("Floor 0: Space 1 is removed and is in use (groups: G)")).toBeTruthy();
        const upload = screen.getByRole("button", { name: "Upload" }) as HTMLButtonElement;
        expect(upload.disabled).toBe(true);
        fireEvent.click(screen.getByRole("checkbox"));
        http.patch.mockResolvedValue({ data: {} });
        await act(async () => fireEvent.click(upload));
        expect(urlOf(http.patch)).toBe("building_floor/10");
        expect(http.patch.mock.calls[0][1]).toMatchObject({ confirm: true, floorFileName: "new.geojson" });
    });
    it("creates a land", async () => {
        render(<SitesContainer />);
        fireEvent.click(screen.getByRole("button", { name: "New site" }));
        fireEvent.change(screen.getByLabelText("Kind"), { target: { value: "land" } });
        fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Field" } });
        await pick("Choose the GeoJSON file");
        expect(screen.getByText("Its outline and 0 spaces")).toBeTruthy();
        http.post.mockResolvedValue({ data: {} });
        await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create" })));
        expect(urlOf(http.post)).toBe("building");
        expect(http.post.mock.calls[0][1]).toMatchObject({ name: "Field", kind: "land", buildingFileName: "new.geojson" });
    });
    it("with several accounts, shows the sites of one and makes a new one in it", async () => {
        tables.accounts = [...ONE_CUSTOMER, { id: 2, name: "Acme" }];
        render(<SitesContainer />);
        expect(screen.queryByRole("option", { name: "Main" })).toBeNull(); // (that of the platform has no sites)
        fireEvent.change(screen.getByLabelText("Account"), { target: { value: "2" } });
        expect(screen.queryByText("Main hall")).toBeNull();
        expect(screen.getByText("Land · Acme")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "New site" }));
        fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Hall 2" } });
        await pick("Choose the GeoJSON file");
        http.post.mockResolvedValue({ data: {} });
        await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create" })));
        expect(http.post.mock.calls[0][1]).toMatchObject({ name: "Hall 2", accountId: 2 });
        tables.accounts = ONE_CUSTOMER;
        useUiStore.getState().reset();
    });
    it("asks the account of a new site when none is chosen", async () => {
        tables.accounts = [...ONE_CUSTOMER, { id: 2, name: "Acme" }];
        render(<SitesContainer />);
        fireEvent.click(screen.getByRole("button", { name: "New site" }));
        fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Hall 3" } });
        await pick("Choose the GeoJSON file");
        const create = screen.getByRole("button", { name: "Create" }) as HTMLButtonElement;
        expect(create.disabled).toBe(true);
        fireEvent.change(screen.getByRole("option", { name: "Choose the account" }).closest("select")!, { target: { value: "2" } });
        expect(create.disabled).toBe(false);
        tables.accounts = ONE_CUSTOMER;
        useUiStore.getState().reset();
    });
    it("makes none before the first account of a customer", () => {
        tables.accounts = ONE_CUSTOMER.slice(0, 1);
        const { buildings } = tables;
        tables.buildings = NONE;
        render(<SitesContainer />);
        expect((screen.getByRole("button", { name: "New site" }) as HTMLButtonElement).disabled).toBe(true);
        expect(screen.getByText(/Platform admin → Accounts/)).toBeTruthy();
        Object.assign(tables, { accounts: ONE_CUSTOMER, buildings });
    });
    it("deletes what is in use only when it is asked again", async () => {
        render(<SitesContainer />);
        fireEvent.click(screen.getByText("Floor 0 · Ground"));
        fireEvent.click(screen.getByRole("button", { name: "Delete" }));
        http.delete.mockReturnValueOnce(refused(409, "It is in use — groups: G"));
        await act(async () => fireEvent.click(screen.getByRole("button", { name: "Delete" })));
        expect(screen.getByRole("alert").textContent).toContain("groups: G");
        http.delete.mockResolvedValue({ data: {} });
        await act(async () => fireEvent.click(screen.getByRole("button", { name: "Delete anyway" })));
        expect(urlOf(http.delete)).toBe("building_floor/10?confirm=true");
        await waitFor(() => expect(screen.queryByRole("form")).toBeNull());
    });
});

describe("the sites of an organization", () => {
    it("adds and takes away sites; the main one stays while there are others", () => {
        const onChange = vi.fn();
        render(<OrgSitesField value={{ buildingIds: [1], mainBuildingId: 1 }} onChange={onChange} />);
        // (the only one can be taken away: an organization may have no sites)
        fireEvent.click(screen.getByLabelText("Main hall"));
        expect(onChange).toHaveBeenCalledWith({ buildingIds: [], mainBuildingId: null });
        fireEvent.click(screen.getByLabelText("Yard (land)"));
        expect(onChange).toHaveBeenCalledWith({ buildingIds: [1, 2], mainBuildingId: 1 });
    });
    it("are those of its account", () => {
        render(<OrgSitesField accountId={2} value={{ buildingIds: [2], mainBuildingId: 2 }} onChange={vi.fn()} />);
        expect(screen.queryByLabelText("Main hall")).toBeNull();
        expect(screen.getByLabelText("Yard (land)")).toBeTruthy();
    });
});
