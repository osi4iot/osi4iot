import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const put = vi.fn();
const del = vi.fn();
vi.mock("../../../tools/axiosIntance", () => ({ getAxiosInstance: () => ({ get, put, delete: del }) }));
vi.mock("../../../contexts/authContext", () => ({
    useAuthState: () => ({ accessToken: "a", refreshToken: "r", userRole: "OrgAdmin" }),
    useAuthDispatch: () => vi.fn(),
}));

import GeoProviderKeysContainer from "./GeoProviderKeysContainer";

const org = { id: 3, name: "Org", acronym: "ORG" } as never;
const keys = [
    { provider: "aemet", label: "AEMET OpenData", set: true, keyEnd: "x9Qz", updatedBy: "ana", updatedAt: "2026-12-22T10:00:00Z" },
    { provider: "openmeteo", label: "Open-Meteo (commercial use)", set: false },
];

beforeEach(() => {
    get.mockReset();
    put.mockReset();
    del.mockReset();
    get.mockResolvedValue({ data: keys });
    put.mockResolvedValue({ data: {} });
    del.mockResolvedValue({ data: { removed: true } });
});

describe("Data providers", () => {
    it("shows which keys are set, only by their end, and saves a new one", async () => {
        render(<GeoProviderKeysContainer orgsManaged={[org]} />);
        expect(await screen.findByText("••••x9Qz")).toBeTruthy();
        expect(get).toHaveBeenCalledWith(expect.stringMatching(/\/admin_api\/geo_provider_keys\/3$/), expect.anything());
        expect(screen.getByText("Not set")).toBeTruthy();
        const save = screen.getAllByText("Save")[0] as HTMLButtonElement;
        expect(save.disabled).toBe(true);
        fireEvent.change(screen.getByLabelText("New key of Open-Meteo (commercial use)"), { target: { value: "  abc123  " } });
        fireEvent.click(screen.getByText("Save"));
        await waitFor(() => expect(put).toHaveBeenCalledWith(expect.stringMatching(/geo_provider_key\/3\/openmeteo$/), { key: "abc123" }, expect.anything()));
    });

    it("removes a key after asking", async () => {
        vi.spyOn(window, "confirm").mockReturnValue(true);
        render(<GeoProviderKeysContainer orgsManaged={[org]} />);
        fireEvent.click(await screen.findByText("Remove"));
        await waitFor(() => expect(del).toHaveBeenCalledWith(expect.stringMatching(/geo_provider_key\/3\/aemet$/), expect.anything()));
    });
});
