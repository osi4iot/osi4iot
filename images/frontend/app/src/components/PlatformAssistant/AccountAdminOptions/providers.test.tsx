import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const http = { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() };
vi.mock("../../../tools/axiosIntance", () => ({ getAxiosInstance: () => http }));
const auth = { accessToken: "a", refreshToken: "r" };
const dispatch = vi.fn();
vi.mock("../../../contexts/authContext", () => ({ useAuthState: () => auth, useAuthDispatch: () => dispatch, logout: vi.fn() }));
vi.mock("react-toastify", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("../../Tools/DeleteModal", () => ({ default: (_t: string, _q: string, _c: string, action: (hide: () => void) => void) => [() => action(() => {})] }));

import { useUiStore } from "../../../state/uiStore";
import type { IAccount } from "./accountModel";
import ProvidersContainer from "./ProvidersContainer";

const account = (id: Id, name: string, isMain = false): IAccount => ({
    id, accountUid: `u${id}`, name, acronym: name, isMain, numOrganizations: 1, numSites: 1, numUsers: 1, created: "",
});
const accounts = [account("1", "Main", true), account("2", "Acme")];
const llm = { id: "p1", name: "Bedrock Ireland", type: "bedrock", url: "https://bedrock-runtime.eu-west-1.amazonaws.com", keyEnd: "abcd", updatedBy: "ana", updated: "2026-12-29T10:00:00Z", organizations: ["Plant"] };
const keys = [
    { provider: "aemet", label: "AEMET OpenData", set: true, keyEnd: "x9Qz", updatedBy: "ana", updatedAt: "2026-12-29T10:00:00Z", organizations: [] },
    { provider: "openmeteo", label: "Open-Meteo (commercial use)", set: false, organizations: [] },
];
const pathOf = (f: ReturnType<typeof vi.fn>) => String(f.mock.calls.at(-1)?.[0]).split("/admin_api/")[1];
const show = () => act(async () => void render(<ProvidersContainer accounts={accounts} />));
const write = (name: string, value: string) => fireEvent.change(document.querySelector(`input[name=${name}]`)!, { target: { value } });
const submit = () => act(async () => void fireEvent.submit(document.querySelector("form")!));

beforeEach(() => {
    useUiStore.getState().reset();
    Object.values(http).forEach((f) => f.mockReset().mockResolvedValue({ data: { message: "ok" } }));
    http.get.mockImplementation(async (url: string) => ({ data: url.endsWith("llm_providers") ? [llm] : keys }));
});

describe("Account admin → Providers", () => {
    it("shows the providers of the account and their keys, only by their end", async () => {
        await show();
        expect(pathOf(http.get)).toBe("account/2/geo_provider_keys");
        expect(screen.getByText("Bedrock Ireland")).toBeInTheDocument();
        expect(screen.getByText("••••abcd")).toBeInTheDocument();
        expect(screen.getByText("Used by Plant")).toBeInTheDocument();
        expect(screen.getByText("••••x9Qz")).toBeInTheDocument();
        // the main account too: its organization may use LLM
        await act(async () => void fireEvent.change(screen.getByLabelText("Account"), { target: { value: "1" } }));
        expect(pathOf(http.get)).toBe("account/1/geo_provider_keys");
    });
    it("makes one, which needs its key", async () => {
        await show();
        await act(async () => void fireEvent.click(screen.getByRole("button", { name: /LLM provider/ })));
        write("name", "OpenAI");
        await submit();
        expect(http.post).not.toHaveBeenCalled();
        write("key", "sk-1");
        await submit();
        await waitFor(() => expect(http.post).toHaveBeenCalled());
        expect(pathOf(http.post)).toBe("account/2/llm_provider");
        expect(http.post.mock.calls[0][1]).toEqual({ name: "OpenAI", type: "openai", url: "https://api.openai.com/v1", key: "sk-1" });
    });
    it("changes one: the key saved is kept unless it goes to another address", async () => {
        await show();
        await act(async () => void fireEvent.click(screen.getAllByRole("button", { name: /Edit/ })[0]));
        write("url", "https://bedrock-runtime.eu-west-3.amazonaws.com");
        await submit();
        expect(http.put).not.toHaveBeenCalled();
        write("url", `${llm.url}/`);
        write("name", "Bedrock");
        await submit();
        await waitFor(() => expect(http.put).toHaveBeenCalled());
        expect(pathOf(http.put)).toBe("account/2/llm_provider/p1");
        expect(http.put.mock.calls[0][1]).toMatchObject({ name: "Bedrock", key: "" });
    });
    it("sets and deletes the key of a data provider", async () => {
        await show();
        await act(async () => void fireEvent.click(screen.getByRole("button", { name: /Set key/ })));
        write("key", "  abc123 ");
        await submit();
        await waitFor(() => expect(http.put).toHaveBeenCalled());
        expect(pathOf(http.put)).toBe("account/2/geo_provider_key/openmeteo");
        expect(http.put.mock.calls[0][1]).toEqual({ key: "abc123" });
        await act(async () => void fireEvent.click(await screen.findByRole("button", { name: /Delete key/ })));
        expect(pathOf(http.delete)).toBe("account/2/geo_provider_key/aemet");
    });
});
