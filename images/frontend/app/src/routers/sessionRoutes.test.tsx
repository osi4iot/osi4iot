import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import axios from "axios";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "../contexts/authContext";
import SelectOrganizationPage from "../pages/SelectOrganizationPage";
import SessionOrgButton from "../components/Layout/SessionOrgButton";
import { closeSessionOrg, lastOrgOf, openSessionOrg, SessionOrg, sessionOrgId, useSessionOrgStore } from "../state/sessionOrg";
import { useUiStore } from "../state/uiStore";
import { PublicRoute } from "./PublicRoute";
import { SELECT_ORG_ROUTE, WithSessionOrg } from "./sessionRoutes";

vi.hoisted(() => {
    localStorage.setItem("iot_platform_auth", JSON.stringify({ userName: "u", accessToken: "a.b.c", refreshToken: "r" }));
});

const org = (id: Id, accountId: Id): SessionOrg => ({
    id,
    name: `Org ${id}`,
    acronym: `O${id}`,
    isMain: false,
    accountId,
    accountName: `Account ${accountId}`,
});
let orgs: SessionOrg[];

const Where = () => {
    const { pathname, search } = useLocation();
    return <span data-testid="path">{pathname + search}</span>;
};
const at = (path: string, state?: unknown) =>
    render(
        <AuthProvider>
            <MemoryRouter initialEntries={[{ pathname: path, state }]}>
                <SessionOrgButton />
                <Where />
                <Routes>
                    <Route path="/login" element={<PublicRoute><p>login</p></PublicRoute>} />
                    <Route path={SELECT_ORG_ROUTE} element={<SelectOrganizationPage />} />
                    <Route path="/platform_assistant/group" element={<WithSessionOrg><p>the groups</p></WithSessionOrg>} />
                    <Route path="*" element={<p>another page</p>} />
                </Routes>
            </MemoryRouter>
        </AuthProvider>,
    );
const path = () => screen.getByTestId("path").textContent;

describe("the organization of the session", () => {
    beforeEach(() => {
        vi.spyOn(axios, "get").mockImplementation(async (url) => ({
            data: url.endsWith("session_organizations") ? orgs : { userRole: "AccountAdmin" },
        }));
        orgs = [org("1", "1"), org("2", "1"), org("3", "2")];
    });
    afterEach(() => {
        vi.restoreAllMocks();
        closeSessionOrg();
        localStorage.removeItem("iot_platform_session_org");
        useUiStore.getState().reset();
    });

    it("is chosen after signing in, the account first, and then the page asked for is opened", async () => {
        at("/login", { from: { pathname: "/platform_assistant/group", search: "", hash: "" } });
        const account = await screen.findByRole("combobox", { name: "Account" });
        expect(path()).toBe(SELECT_ORG_ROUTE);
        const options = () => [...(screen.getByRole("combobox", { name: "Organization" }) as HTMLSelectElement).options].map((o) => o.text);
        expect(options()).toEqual(["Org 1", "Org 2"]);
        fireEvent.change(account, { target: { value: "2" } });
        expect(options()).toEqual(["Org 3"]);
        fireEvent.click(screen.getByRole("button", { name: "Enter" }));
        expect(await screen.findByText("the groups")).toBeInTheDocument();
        expect(sessionOrgId()).toBe("3");
        expect(screen.getByRole("button", { name: "Account 2 · Org 3" })).toBeEnabled();
    });

    it("is not asked when there is only one, nor by the pages that are of all of them", async () => {
        orgs = [org("5", "1")];
        const first = at("/platform_assistant/group");
        expect(await screen.findByText("the groups")).toBeInTheDocument();
        expect(sessionOrgId()).toBe("5");
        expect(screen.getByRole("button", { name: "Account 1 · Org 5" })).toBeDisabled();
        first.unmount();
        act(closeSessionOrg);
        at("/login", { from: { pathname: "/alarms", search: "?x=1", hash: "" } });
        expect(await screen.findByText("another page")).toBeInTheDocument();
        expect(path()).toBe("/alarms?x=1");
    });

    it("signing out closes it, and it is the one offered the next time, only to the same user", async () => {
        openSessionOrg(orgs[1], "u");
        closeSessionOrg();
        expect(sessionOrgId()).toBeNull();
        expect(lastOrgOf("another")).toBeNull();
        at(SELECT_ORG_ROUTE);
        expect(await screen.findByRole("combobox", { name: "Organization" })).toHaveValue("2");
        expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
    });

    it("another one forgets what was open of the one before, and nothing else", () => {
        openSessionOrg(orgs[0], "u");
        useUiStore.getState().setValue("home.groupId", 7);
        useUiStore.getState().setValue("org.optionToShow", "Groups");
        openSessionOrg({ ...orgs[0], name: "Renamed" }, "u");
        expect(useUiStore.getState().values).toHaveProperty(["home.groupId"], 7);
        openSessionOrg(orgs[1], "u");
        expect(useUiStore.getState().values).toEqual({ "org.optionToShow": "Groups" });
    });

    it("one that is of the user no longer has to be chosen again", async () => {
        openSessionOrg(org("9", "1"), "u");
        useSessionOrgStore.setState({ choices: null });
        at("/platform_assistant/group");
        expect(await screen.findByRole("combobox", { name: "Account" })).toBeInTheDocument();
        expect(path()).toBe(SELECT_ORG_ROUTE);
    });

    it("the administrator of an account without organizations goes to make the first one", async () => {
        orgs = [];
        at("/platform_assistant/group");
        fireEvent.click(await screen.findByRole("button", { name: "Account admin" }));
        await waitFor(() => expect(path()).toBe("/platform_assistant/account"));
    });
});
