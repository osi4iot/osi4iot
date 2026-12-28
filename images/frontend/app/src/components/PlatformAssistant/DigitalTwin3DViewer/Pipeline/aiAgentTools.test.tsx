import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

const get = vi.fn();
vi.mock("../../../../contexts/authContext", () => ({
    useAuthState: () => ({ accessToken: "a", refreshToken: "r" }),
    useAuthDispatch: () => () => {},
}));
vi.mock("../../../../tools/axiosIntance", () => ({ getAxiosInstance: () => ({ get }) }));

import AiAgentToolsSelect from "./AiAgentToolsSelect";

const server = (name: string, optIn?: boolean) => ({ name, label: name, description: "", condition: "", optIn });
let group = 100;

beforeEach(() => {
    get.mockResolvedValue({ data: { skills: [], mcpServers: [server("sensor_history"), server("fem_solver", true)] } });
    group++;
});

const show = async (mcpServers: string[] | undefined) => {
    const changed = vi.fn();
    render(
        <AiAgentToolsSelect groupId={`${group}`} mcpServers={mcpServers} skills={[]} onChangeMcpServers={changed} onChangeSkills={() => {}} />,
    );
    await waitFor(() => screen.getByText(/fem_solver \(fem_solver\)/));
    const boxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    return { changed, history: boxes[0], fem: boxes[1] };
};

test("a node without the setting has every server except those that must be chosen", async () => {
    const { changed, history, fem } = await show(undefined);
    expect(history.checked).toBe(true);
    expect(fem.checked).toBe(false);
    fireEvent.click(fem);
    expect(changed).toHaveBeenCalledWith(["sensor_history", "fem_solver"]);
});

test("removing another server does not choose it", async () => {
    const { changed, history } = await show(undefined);
    fireEvent.click(history);
    expect(changed).toHaveBeenCalledWith([]);
});

test("a node that chose it has it", async () => {
    const { changed, fem } = await show(["fem_solver"]);
    expect(fem.checked).toBe(true);
    fireEvent.click(fem);
    expect(changed).toHaveBeenCalledWith([]);
});

test("with fem_solver, it says that the models solved are shown by themselves", async () => {
    const view = (servers: string[]) => (
        <AiAgentToolsSelect groupId={`${group}`} mcpServers={servers} skills={[]} onChangeMcpServers={() => {}} onChangeSkills={() => {}} />
    );
    const { rerender } = render(view(["sensor_history"]));
    await waitFor(() => screen.getByText(/fem_solver \(fem_solver\)/));
    expect(screen.queryByText(/is shown by itself/)).toBeNull();
    rerender(view(["fem_solver"]));
    expect(screen.getByText(/is shown by itself/)).toBeInTheDocument();
});
