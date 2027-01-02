import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ listGroupRoles: vi.fn() }));
vi.mock("../../GroupAdminOptions/groupRolesApi", () => api);

import type { RolePermissions } from "../../GroupAdminOptions/groupRolesApi";
import ActionButton, { ActionContext } from "./ActionButton";
import type { ActionClient, ActionState } from "./actionRequests";
import ViewAsMenu from "./ViewAsMenu";
import { actionRefusal, VIEW_AS_VIEWER, viewerRoleOf, type ViewAsRole } from "./viewerRole";

const permissions: RolePermissions = { slideTags: ["Operation"], simulators: false, chat: false, actions: ["wind", "stop"], femModels: false };
const operator: ViewAsRole = { id: "r1" as Id, name: "Operator", permissions };
const auth = { accessToken: "", refreshToken: "", authDispatch: () => undefined };

describe("The role in the viewer", () => {
    it("is that of the group, and a Viewer without one has everything of a Viewer", () => {
        const access = { role: "Viewer" as const, groupRole: { id: "r1" as Id, name: "Operator", permissions } };
        expect(viewerRoleOf(access, null, false)).toEqual({ name: "Operator", chat: false, simulators: false, femModels: false });
        expect(viewerRoleOf({ role: "Viewer", groupRole: null }, null, false)).toEqual({ name: null, chat: true, simulators: true, femModels: true });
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
