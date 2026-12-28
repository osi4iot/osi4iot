import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const http = { post: vi.fn() };
vi.mock("../../../tools/axiosIntance", () => ({ getAxiosInstance: () => http }));
vi.mock("../../../contexts/authContext", () => ({ useAuthState: () => ({ accessToken: "a", refreshToken: "r" }), useAuthDispatch: () => vi.fn(), logout: vi.fn() }));
vi.mock("../../../contexts/orgsOptions", () => ({ useOrgsDispatch: () => vi.fn(), setOrgsOptionToShow: vi.fn() }));
vi.mock("react-toastify", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("./SelectGlobalUsers", () => ({ default: () => null }));
const MAIN = { id: "1", name: "Main Account", isMain: true };
const tables: Record<string, unknown[]> = {};
vi.mock("../../../state", async () => {
    const { usePersistentState } = await vi.importActual<typeof import("../../../state/uiStore")>("../../../state/uiStore");
    return { usePersistentState, useTable: (name: string) => tables[name], useIsPlatformAdmin: () => true, reloadTable: vi.fn() };
});

import { useUiStore } from "../../../state/uiStore";
import CreateOrganization from "./CreateOrganization";

const show = () =>
    render(
        <CreateOrganization
            backToTable={vi.fn()}
            refreshOrgs={vi.fn()}
            setOrgInputData={vi.fn()}
            orgInputData={{
                name: "", acronym: "", buildingId: null, natsAccessControl: "Pub & Sub",
                orgAdminArray: [{ firstName: "A", surname: "B", email: "a@x.org", login: "", password: "" }],
            } as any}
        />,
    );
const write = (name: string, value: string) => fireEvent.change(document.querySelector(`input[name=${name}]`)!, { target: { value } });
const submit = () => act(async () => void fireEvent.submit(document.querySelector("form")!));

beforeEach(() => {
    useUiStore.getState().reset();
    http.post.mockReset().mockResolvedValue({ data: { message: "ok" } });
    tables.accounts = [MAIN, { id: "acc-2", name: "Acme" }, { id: "acc-3", name: "Umbrella" }];
    tables.buildings = [{ id: "20", accountId: "acc-2", name: "Yard" }, { id: "30", accountId: "acc-3", name: "Tower" }];
});

describe("the account of a new organization", () => {
    it("is said also when there is only one, which may have no sites: the organization is made without them", async () => {
        tables.accounts = [MAIN, { id: "acc-2", name: "Acme" }];
        tables.buildings = [];
        show();
        expect(screen.getByText("Account")).toBeTruthy();
        expect(screen.getByText("Acme")).toBeTruthy();
        expect(screen.getByText(/The account Acme has no sites yet/)).toBeTruthy();
        write("name", "Ideas");
        write("acronym", "IDEAS");
        await submit();
        await waitFor(() => expect(http.post).toHaveBeenCalled());
        expect(http.post.mock.calls[0][1]).toMatchObject({ accountId: "acc-2", buildingId: null, buildingIds: [] });
    });
    it("may have sites that the organization does not take", async () => {
        useUiStore.getState().setValue("account.chosen", "acc-2");
        show();
        write("name", "Ideas");
        write("acronym", "IDEAS");
        fireEvent.click(screen.getByLabelText("Yard"));
        expect(await screen.findByText(/Without a site/)).toBeTruthy();
        await submit();
        await waitFor(() => expect(http.post).toHaveBeenCalled());
        expect(http.post.mock.calls[0][1]).toMatchObject({ accountId: "acc-2", buildingId: null, buildingIds: [] });
    });
    it("is asked with several, and gives its sites", async () => {
        show();
        write("name", "Plant");
        write("acronym", "PLANT");
        expect(screen.getByText(/Choose first the account/)).toBeTruthy();
        await submit();
        expect(http.post).not.toHaveBeenCalled();
        fireEvent.keyDown(document.querySelector("form [role=combobox]")!, { key: "ArrowDown" });
        expect(screen.queryByText("Main Account")).toBeNull();
        await act(async () => void fireEvent.click(screen.getByText("Umbrella")));
        expect(screen.getByText("Tower")).toBeTruthy();
        expect(screen.queryByText("Yard")).toBeNull();
        await submit();
        await waitFor(() => expect(http.post).toHaveBeenCalled());
        expect(http.post.mock.calls[0][1]).toMatchObject({ name: "Plant", accountId: "acc-3", buildingId: "30", buildingIds: ["30"] });
        expect(http.post.mock.calls[0][1].role).toBeUndefined();
    });
    it("is the one chosen in the other pages of the layer", () => {
        useUiStore.getState().setValue("account.chosen", "acc-2");
        show();
        expect(screen.getByText("Acme")).toBeTruthy();
        expect(screen.getByText("Yard")).toBeTruthy();
    });
});
