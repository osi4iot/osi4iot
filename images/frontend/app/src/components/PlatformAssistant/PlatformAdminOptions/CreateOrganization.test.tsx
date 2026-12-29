import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const http = { get: vi.fn(), post: vi.fn() };
vi.mock("../../../tools/axiosIntance", () => ({ getAxiosInstance: () => http }));
const auth = { accessToken: "a", refreshToken: "r" };
const dispatch = vi.fn();
vi.mock("../../../contexts/authContext", () => ({ useAuthState: () => auth, useAuthDispatch: () => dispatch, logout: vi.fn() }));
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
    http.get.mockReset().mockImplementation(async (url: string) => {
        const path = url.split("/admin_api/")[1];
        if (path === "account/acc-2/llm_providers") return { data: [{ id: "p1", name: "OpenAI", type: "openai", url: "https://api.openai.com/v1", keyEnd: "abcd", organizations: [] }] };
        if (path === "account/acc-2/llm_provider/p1/models") return { data: { providerType: "openai", listed: true, models: [{ id: "gpt-5-mini", name: "gpt-5-mini", supportsTools: true }, { id: "tts-1", name: "tts-1", supportsTools: false }] } };
        if (path.endsWith("geo_provider_keys")) return { data: [{ provider: "aemet", label: "AEMET OpenData", set: true, keyEnd: "x9Qz", organizations: [] }] };
        return { data: [] };
    });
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
        // (its sites and its data providers)
        expect(screen.getAllByText(/Choose first the account/)).toHaveLength(2);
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

describe("what a new organization may use of its account", () => {
    it("is nothing until it is ticked, and is sent by its provider", async () => {
        useUiStore.getState().setValue("account.chosen", "acc-2");
        show();
        write("name", "Ideas");
        write("acronym", "IDEAS");
        await act(async () => void fireEvent.keyDown(document.getElementsByName("llmEnabled")[0]?.closest("div")?.querySelector("[role=combobox]") ?? screen.getAllByRole("combobox").at(-1)!, { key: "ArrowDown" }));
        await act(async () => void fireEvent.click(screen.getAllByText("Enabled").at(-1)!));
        fireEvent.click(await screen.findByLabelText("gpt-5-mini"));
        const other = screen.getByLabelText("Another model of OpenAI");
        fireEvent.change(other, { target: { value: " my-model " } });
        fireEvent.click(screen.getByRole("button", { name: "Add" }));
        expect(await screen.findByText("2 granted")).toBeInTheDocument();
        write("llmMonthlyTokenLimit", "2000000");
        fireEvent.click(screen.getByLabelText(/AEMET OpenData/));
        await submit();
        await waitFor(() => expect(http.post).toHaveBeenCalled());
        const sent = http.post.mock.calls[0][1];
        expect(sent).toMatchObject({
            llmEnabled: true,
            llmModels: [{ providerId: "p1", model: "gpt-5-mini" }, { providerId: "p1", model: "my-model" }],
            llmMonthlyTokenLimit: 2000000,
            llmTokenWarningPercent: 80,
            geoProviders: ["aemet"],
        });
        // (admin_api refuses a field that it does not know)
        expect(Object.keys(sent).filter((name) => /provider(Url|Type|ApiKey)|AllowedModels/i.test(name))).toEqual([]);
    });
});
