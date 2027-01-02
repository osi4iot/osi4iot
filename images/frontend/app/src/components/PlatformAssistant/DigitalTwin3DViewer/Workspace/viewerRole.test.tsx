import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ listGroupRoles: vi.fn() }));
vi.mock("../../GroupAdminOptions/groupRolesApi", async (original) => ({ ...(await original<object>()), ...api }));

import type { RolePermissions } from "../../GroupAdminOptions/groupRolesApi";
import ActionButton, { ActionContext } from "./ActionButton";
import type { ActionClient, ActionState } from "./actionRequests";
import ViewAsMenu from "./ViewAsMenu";
import { actionRefusal, editsTwin, reaches, reachesAll, roleInTwin, seesSomeTab, VIEW_AS_VIEWER, viewerRoleOf, type ViewAsRole } from "./viewerRole";

const permissions: RolePermissions = { slideTags: ["Operation"], simulators: false, chat: false, actions: ["wind", "stop"], femModels: false, viewTabs: "hidden", operateTabs: "hidden", femModelsEdit: false, byFolders: false, restOfGroup: "hidden" };
const operator: ViewAsRole = { id: "r1" as Id, name: "Operator", base: "Viewer", permissions };
const builder: ViewAsRole = {
    id: "r2" as Id,
    name: "Builder",
    base: "Editor",
    permissions: { slideTags: null, simulators: true, chat: true, actions: null, femModels: true, viewTabs: "edit", operateTabs: "see", femModelsEdit: false, byFolders: false, restOfGroup: "hidden" },
};
const auth = { accessToken: "", refreshToken: "", authDispatch: () => undefined };

describe("The role in the viewer", () => {
    it("is that of the group, and a Viewer without one has everything of a Viewer", () => {
        const access = { role: "Viewer" as const, groupRole: { id: "r1" as Id, name: "Operator", permissions } };
        expect(viewerRoleOf(access, null, false)).toMatchObject({ name: "Operator", chat: false, simulators: false, femModels: false });
        expect(viewerRoleOf({ role: "Viewer", groupRole: null }, null, false)).toMatchObject({ name: null, chat: true, simulators: true, femModels: true });
        // the chat does not start until the role is known, except for an editor
        expect(viewerRoleOf(undefined, null, false).chat).toBe(false);
        expect(viewerRoleOf(undefined, null, true).chat).toBe(true);
        // and when it cannot be read the servers decide
        expect(viewerRoleOf(null, null, false).chat).toBe(true);
    });
    it("is the one looked through for an administrator", () => {
        const admin = { role: "Admin" as const, groupRole: null };
        expect(viewerRoleOf(admin, operator, true)).toMatchObject({ name: "Operator", chat: false });
        expect(viewerRoleOf(admin, VIEW_AS_VIEWER, true)).toMatchObject({ name: "Viewer", chat: true });
        expect([["wind", "Editor"], ["stop", "Admin"], ["look", "Viewer"]].map(([a, min]) => actionRefusal(operator, a, min) === "")).toEqual([true, false, false]);
        expect([["wind", "Editor"], ["look", "Viewer"]].map(([a, min]) => actionRefusal(VIEW_AS_VIEWER, a, min) === "")).toEqual([false, true]);
    });
});

describe("A role that starts from Editor", () => {
    it("has a level in the tabs of each class, and without a role an Editor edits them all", () => {
        const role = viewerRoleOf({ role: "Admin", groupRole: null }, builder, true);
        expect(role.tabs).toEqual({ View: "edit", Operate: "see" });
        expect([reaches(role, "View", "edit"), reaches(role, "Operate", "see"), reaches(role, "Operate", "run")]).toEqual([true, true, false]);
        expect([reachesAll(role, "see"), reachesAll(role, "run"), seesSomeTab(role), role.femModelsEdit]).toEqual([true, false, true, false]);
        expect(reachesAll(viewerRoleOf({ role: "Editor", groupRole: null }, null, true), "edit")).toBe(true);
    });
    it("launches the actions of an Editor when it does not name them", () => {
        expect([["wind", "Editor"], ["stop", "Admin"]].map(([a, min]) => actionRefusal(builder, a, min) === "")).toEqual([true, false]);
    });
});

describe("A role by folders", () => {
    const reach = { all: false as const, rest: "hidden" as const, assets: {}, topics: {}, nodes: {}, digitalTwins: { north: "edit" as const, south: "see" as const } };
    it("only looks at the digital twins that it sees, and does not know of the others", () => {
        expect(roleInTwin(builder, reach, "north" as Id)).toBe(builder);
        expect(roleInTwin(builder, reach, "south" as Id)).toEqual({ ...builder, base: "Viewer" });
        expect(roleInTwin(builder, reach, "other" as Id)).toBeNull();
        expect(roleInTwin(operator, { all: true }, "other" as Id)).toBe(operator);
    });
    it("edits those of the folders that it edits; without folders, all of them", () => {
        const access = { role: "Editor" as const, groupRole: null, reach };
        expect(["north", "south", "other"].map((id) => editsTwin(access, id as Id))).toEqual([true, false, false]);
        expect([editsTwin({ role: "Editor", groupRole: null }, "x" as Id), editsTwin(undefined, "x" as Id), editsTwin(null, "x" as Id)]).toEqual([true, true, true]);
    });
});

describe("View as…", () => {
    beforeEach(() => api.listGroupRoles.mockResolvedValue([{ ...operator, groupId: "g", description: "", base: "Viewer", members: [] }]));
    it("chooses a role, and comes back", async () => {
        const onChange = vi.fn().mockResolvedValue(undefined);
        const { rerender } = render(<ViewAsMenu groupId={"g" as Id} auth={auth} viewAs={null} onChange={onChange} />);
        fireEvent.click(screen.getByRole("button", { name: "View as…" }));
        fireEvent.click(await screen.findByRole("menuitem", { name: /Operator/ }));
        await waitFor(() => expect(onChange).toHaveBeenCalledWith(operator));
        rerender(<ViewAsMenu groupId={"g" as Id} auth={auth} viewAs={operator} onChange={onChange} />);
        expect(screen.getByRole("status")).toHaveTextContent("As Operator");
        fireEvent.click(screen.getByRole("button", { name: "Back to your view" }));
        await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(null));
    });
    it("leaves without its button the actions that the role cannot launch", () => {
        const info = { name: "stop", description: "", parameters: [], effects: [], estimatedTime: "", minRole: "Admin", confirm: "never" as const };
        const state: ActionState = { info, allowed: true, running: false };
        const client = { get: () => state, watch: () => () => undefined, launch: vi.fn(), close: () => undefined } as unknown as ActionClient;
        render(
            <ActionContext.Provider value={{ client, refusal: (a, min) => actionRefusal(operator, a, min) }}>
                <ActionButton action="stop" label="Stop" />
                <ActionButton action="wind" label="Wind" />
            </ActionContext.Provider>,
        );
        expect(screen.getByRole("button", { name: "Stop" })).toBeDisabled();
    });
});
