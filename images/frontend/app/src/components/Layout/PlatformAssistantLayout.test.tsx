import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "../../contexts/authContext";
import { useSessionStore } from "../../state/sessionStore";
import { useUiStore } from "../../state/uiStore";
import PlatformAssistantLayout from "./PlatformAssistantLayout";

// the groups the user administers or edits (the sections only for administrators): none here
vi.mock("../../state", () => ({ useTable: (name: string) => (name === "groupsViewable" ? [{ id: 7, name: "Production" }] : []) }));

vi.hoisted(() => {
    localStorage.setItem("iot_platform_auth", JSON.stringify({ userName: "u", accessToken: "a.b.c", refreshToken: "r" }));
});

const Where = () => <span data-testid="path">{useLocation().pathname}</span>;

const renderAt = (path: string, layer: "home" | "group") =>
    render(
        <AuthProvider>
            <MemoryRouter initialEntries={[path]}>
                <Routes>
                    <Route path="*" element={<PlatformAssistantLayout layer={layer}><Where /></PlatformAssistantLayout>} />
                </Routes>
            </MemoryRouter>
        </AuthProvider>,
    );

describe("menú lateral del asistente", () => {
    afterEach(() => {
        useUiStore.getState().reset();
        useSessionStore.getState().reset();
    });

    it("muestra solo las capas permitidas por el rol", () => {
        act(() => useSessionStore.getState().setUserRole({ userRole: "GroupAdmin" }));
        renderAt("/platform_assistant", "home");
        const nav = screen.getByRole("navigation");
        expect(nav).toHaveTextContent("Group admin");
        expect(nav).not.toHaveTextContent("Organization admin");
        expect(nav).not.toHaveTextContent("Platform admin");
    });

    it("el administrador de una cuenta ve las capas de sus organizaciones, y no la de la plataforma", () => {
        act(() => useSessionStore.getState().setUserRole({ userRole: "AccountAdmin" }));
        renderAt("/platform_assistant", "home");
        const nav = screen.getByRole("navigation");
        expect(nav).toHaveTextContent("Account admin");
        expect(nav).toHaveTextContent("Organization admin");
        expect(nav).not.toHaveTextContent("Platform admin");
    });

    it("al elegir una sección de otra capa se guarda la sección y se navega a la capa", () => {
        act(() => useSessionStore.getState().setUserRole({ userRole: "PlatformAdmin" }));
        renderAt("/platform_assistant", "home");
        fireEvent.click(screen.getByRole("button", { name: "Group admin" }));
        fireEvent.click(screen.getByRole("button", { name: "Assets management" }));
        expect(useUiStore.getState().values["group.optionToShow"]).toBe("Assets management");
        expect(screen.getByTestId("path")).toHaveTextContent("/platform_assistant/group");
    });

    it("marca la sección activa y la muestra en la barra superior", () => {
        act(() => {
            useSessionStore.getState().setUserRole({ userRole: "GroupAdmin" });
            useUiStore.getState().setValue("group.optionToShow", "Skills");
        });
        renderAt("/platform_assistant/group", "group");
        expect(screen.getByRole("button", { name: "Skills" })).toHaveAttribute("aria-current", "page");
        expect(screen.getByRole("banner")).toHaveTextContent("Group admin");
        expect(screen.getByRole("banner")).toHaveTextContent("Skills");
    });

    it("starts Home with the group it shows", () => {
        renderAt("/platform_assistant", "home");
        const first = () => screen.getByRole("navigation").querySelector("li")!.textContent;
        expect(first()).toBe("Select group");
        act(() => useUiStore.getState().setValue("home.groupId", 7));
        expect(first()).toBe("Group · Production");
    });

    it("añade el gemelo digital abierto a la capa principal", () => {
        act(() => {
            useUiStore.getState().setValue("home.digitalTwinGltfData", {});
            useUiStore.getState().setValue("home.digitalTwinSelected", { description: "Wind turbine" });
        });
        renderAt("/platform_assistant", "home");
        expect(screen.getByRole("button", { name: "Digital twin · Wind turbine" })).toBeInTheDocument();
        // first the asset is found, then its digital twin is seen
        const home = [...screen.getByRole("navigation").querySelectorAll("li button")].map((b) => b.textContent).slice(0, 5);
        expect(home).toEqual(["Select group", "Geolocation", "Assets graph", "Digital twin · Wind turbine", "Tutorial"]);
    });
});
