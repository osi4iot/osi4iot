import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const http = { get: vi.fn() };
vi.mock("../../../tools/axiosIntance", () => ({ getAxiosInstance: () => http }));
const auth = { accessToken: "a", refreshToken: "r" };
const dispatch = vi.fn();
vi.mock("../../../contexts/authContext", () => ({ useAuthState: () => auth, useAuthDispatch: () => dispatch, logout: vi.fn() }));

import OrgProvidersContainer, { OrgProviders } from "./OrgProvidersContainer";

const org = { id: "3", name: "Org", acronym: "ORG" } as never;
const answer: OrgProviders = {
    llmEnabled: true,
    models: [
        { provider: "AWS", type: "bedrock", model: "eu.anthropic.claude-haiku-5-5", use: "chat" },
        { provider: "OpenAI", type: "openai", model: "tts-1", use: "speech" },
    ],
    monthlyTokenLimit: 2_000_000,
    warningPercent: 80,
    dataProviders: [
        { provider: "aemet", label: "AEMET OpenData", granted: true, set: true },
        { provider: "openmeteo", label: "Open-Meteo (commercial use)", granted: false, set: true },
        { provider: "cds", label: "Copernicus Climate Data Store", granted: true, set: false },
        { provider: "meteofrance", label: "Météo-France", granted: false, set: false },
    ],
};
const show = () => act(async () => void render(<OrgProvidersContainer orgsManaged={[org]} />));

beforeEach(() => http.get.mockReset().mockResolvedValue({ data: answer }));

describe("Organization admin → Models and data", () => {
    it("shows what the account grants, without anything to change", async () => {
        await show();
        expect(http.get.mock.calls[0][0]).toMatch(/\/admin_api\/organization_providers\/3$/);
        expect(screen.getByText("eu.anthropic.claude-haiku-5-5")).toBeInTheDocument();
        expect(screen.getByText("Speaks")).toBeInTheDocument();
        expect(screen.getByText(/Monthly limit: 2,000,000 tokens/)).toBeInTheDocument();
        for (const state of ["Available", "Only its free service, for non-commercial use", "The account has no key of it yet", "Not available"]) {
            expect(screen.getByText(state)).toBeInTheDocument();
        }
        expect(screen.queryByRole("textbox")).toBeNull();
        expect(screen.getAllByRole("button")).toHaveLength(1); // Refresh
    });
    it("says when it has no LLM or no models", async () => {
        http.get.mockResolvedValue({ data: { ...answer, llmEnabled: false } });
        await show();
        expect(screen.getByText("The organization does not have LLM.")).toBeInTheDocument();
    });
});
