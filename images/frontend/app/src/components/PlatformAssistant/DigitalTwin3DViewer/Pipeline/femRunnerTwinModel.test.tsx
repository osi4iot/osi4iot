import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import FemRunnerTwinModel from "./FemRunnerTwinModel";

vi.mock("../../../../contexts/authContext", () => ({ useAuthState: () => ({ accessToken: "a", refreshToken: "r" }), useAuthDispatch: () => vi.fn() }));
const version = (n: number, state: string, parameters = {}) => ({ version: n, state, note: "", summary: { parameters } });
vi.mock("../FemModels/femModelsApi", () => ({
    listFemModels: async () => [{ id: "m1", name: "tank", title: "The tank", version: { version: 3 } }],
    listFemModelVersions: async () => [version(3, "invalid"), version(2, "ready", { level: { unit: "m", default: 4, max: 8 } }), version(1, "ready")],
}));

const show = (more = {}) => {
    const onChange = vi.fn();
    render(
        <QueryClientProvider client={new QueryClient()}>
            <FemRunnerTwinModel groupId="1" digitalTwinId="2" model="tank" version={0} values={{}} topicRefs={["dev2pdb_1"]} onChange={onChange} {...more} />
        </QueryClientProvider>,
    );
    return onChange;
};

it("gives the parameters of the latest version without errors", async () => {
    const onChange = show();
    const field = await screen.findByLabelText("Value of level");
    expect(field.getAttribute("placeholder")).toBe("4");
    expect(screen.getByText(/now 2/)).toBeTruthy();
    fireEvent.change(field, { target: { value: "{{dev2pdb_1.level|0}}" } });
    expect(onChange).toHaveBeenCalledWith("twinParameters", { level: "{{dev2pdb_1.level|0}}" });
});

it("says what the version does not have", async () => {
    show({ version: 1, values: { level: "5" } });
    expect(await screen.findByText("The version 1 has no parameter level.")).toBeTruthy();
});
