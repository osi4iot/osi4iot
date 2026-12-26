import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const http = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn() }));
vi.mock("axios", () => ({ default: http }));
const navigate = vi.hoisted(() => vi.fn());
vi.mock("react-router", () => ({ useNavigate: () => navigate }));
vi.mock("../components/Layout/Main", () => ({ default: ({ children }: { children: unknown }) => children }));
vi.mock("../components/Layout/Header", () => ({ default: () => null }));
vi.mock("react-toastify", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import RegisterPage from "./RegisterPage";

const field = (name: string) => document.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
const open = async () => {
    window.history.pushState({}, "", "/register?token=t");
    http.get.mockResolvedValue({ data: { firstName: "Ana", surname: "Gil", login: "ana.gil", email: "ana@test.com" } });
    await act(async () => void render(<RegisterPage />));
    fireEvent.change(field("password"), { target: { value: "secret" } });
};
beforeEach(() => navigate.mockReset());

it("shows the username given to the user, and goes to Home once registered", async () => {
    await open();
    expect(field("login").value).toBe("ana.gil");
    http.patch.mockResolvedValue({ data: { message: "A user with username: ana.gil has been registered successfully" } });
    fireEvent.click(screen.getByText("Submit"));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/"));
});

it("stays in the form, to try again, when it could not be done", async () => {
    await open();
    http.patch.mockRejectedValue({ response: { data: { message: "no" } } });
    fireEvent.click(screen.getByText("Submit"));
    await waitFor(() => expect(http.patch).toHaveBeenCalled());
    await waitFor(() => expect((screen.getByText("Submit") as HTMLButtonElement).disabled).toBe(false));
    expect(navigate).not.toHaveBeenCalled();
});
