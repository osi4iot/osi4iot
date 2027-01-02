import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ listGroupRoles: vi.fn(), readRoleOptions: vi.fn(), saveGroupRole: vi.fn(), deleteGroupRole: vi.fn(), copyGroupRole: vi.fn() }));
vi.mock("./groupRolesApi", () => api);
vi.mock("react-toastify", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const auth = vi.hoisted(() => ({ state: { accessToken: "t", refreshToken: "r" }, dispatch: () => {} }));
vi.mock("../../../contexts/authContext", () => ({ useAuthState: () => auth.state, useAuthDispatch: () => auth.dispatch }));

import { toast } from "react-toastify";
import type { IGroupManaged } from "../TableColumns/groupsManagedColumns";
import { memberRoleBody } from "./EditGroupMember";
import type { GroupRole } from "./groupRolesApi";
import RolesContainer from "./RolesContainer";

const groups = [
    { id: "g1", name: "Yard", roleInGroup: "Admin" },
    { id: "g2", name: "Roof", roleInGroup: "Admin" },
    { id: "g3", name: "Only edited", roleInGroup: "Editor" },
] as unknown as IGroupManaged[];
const role = (over: Partial<GroupRole>): GroupRole => ({
    id: "r1" as Id,
    groupId: "g1" as Id,
    name: "Operator",
    description: "Looks after the yard",
    base: "Viewer",
    permissions: { slideTags: ["Operation"], simulators: true, chat: false, actions: ["wind"], femModels: false, viewTabs: "hidden", operateTabs: "hidden", femModelsEdit: false },
    members: ["eva"],
    ...over,
});

describe("The roles of a group", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        api.listGroupRoles.mockResolvedValue([role({}), role({ id: "r2" as Id, name: "Visitor", members: [] })]);
        api.readRoleOptions.mockResolvedValue({
            tags: ["Design", "Operation"],
            actions: [
                { name: "wind", description: "The wind", minRole: "Editor", digitalTwin: "Yard" },
                { name: "wipe", description: "", minRole: "Admin", digitalTwin: "Yard" },
            ],
        });
        for (const change of [api.saveGroupRole, api.deleteGroupRole, api.copyGroupRole]) change.mockResolvedValue("done");
    });
    const cardOf = async (name: string) => (await screen.findByRole("heading", { name })).closest("li")!;

    it("says what each one allows, and one in use is not deleted", async () => {
        render(<RolesContainer groupsManaged={groups} />);
        const operator = await cardOf("Operator");
        expect(operator).toHaveTextContent("Slides: Operation");
        expect(operator).toHaveTextContent("Launches wind");
        expect(operator).toHaveTextContent("1 member: eva");
        expect(within(operator).getByRole("button", { name: /Delete/ })).toBeDisabled();
        expect(screen.getByLabelText("Group").textContent).toBe("YardRoof");
        fireEvent.click(within(await cardOf("Visitor")).getByRole("button", { name: /Delete/ }));
        fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }));
        await waitFor(() => expect(api.deleteGroupRole).toHaveBeenCalledWith("g1", "r2", expect.anything()));
    });

    it("makes one with its tags and actions, never those of an administrator", async () => {
        render(<RolesContainer groupsManaged={groups} />);
        await cardOf("Operator");
        fireEvent.click(screen.getByRole("button", { name: /(New|Create).*role/i }));
        expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
        fireEvent.change(screen.getByLabelText("Name"), { target: { value: " Guard " } });
        fireEvent.click(screen.getByLabelText("Only those with these tags"));
        fireEvent.click(screen.getByLabelText("Design"));
        fireEvent.change(screen.getByLabelText("Another tag"), { target: { value: "Night" } });
        fireEvent.click(screen.getByRole("button", { name: "Add" }));
        fireEvent.click(screen.getByLabelText(/Only these, also/));
        expect(screen.getByLabelText(/^wipe/)).toBeDisabled();
        fireEvent.click(screen.getByLabelText(/^wind/));
        fireEvent.click(screen.getByRole("switch", { name: "Chat with the assistant" }));
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() => expect(api.saveGroupRole).toHaveBeenCalled());
        expect(api.saveGroupRole.mock.calls[0].slice(0, 3)).toEqual([
            "g1",
            null,
            { name: "Guard", description: "", base: "Viewer", permissions: { slideTags: ["Design", "Night"], simulators: true, chat: false, actions: ["wind"], femModels: true, viewTabs: "hidden", operateTabs: "hidden", femModelsEdit: false } },
        ]);
        await cardOf("Operator");
    });

    it("copies one to another group, and keeps the form when it is refused", async () => {
        render(<RolesContainer groupsManaged={groups} />);
        fireEvent.click(within(await cardOf("Operator")).getByRole("button", { name: /Copy/ }));
        const dialog = screen.getByRole("alertdialog");
        expect(within(dialog).getByRole("button", { name: "Copy" })).toBeDisabled();
        fireEvent.change(within(dialog).getByRole("combobox"), { target: { value: "g2" } });
        fireEvent.click(within(dialog).getByRole("button", { name: "Copy" }));
        await waitFor(() => expect(api.copyGroupRole).toHaveBeenCalledWith("g1", "r1", "g2", expect.anything()));
        await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
        api.saveGroupRole.mockRejectedValue({ response: { data: { message: "The group already has it" } } });
        fireEvent.click(within(await cardOf("Operator")).getByRole("button", { name: /Edit/ }));
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith("The group already has it"));
        expect(screen.getByLabelText("Name")).toHaveValue("Operator");
    });

    it("makes one from Editor: all the slides, and a level for the tabs of each class", async () => {
        render(<RolesContainer groupsManaged={groups} />);
        await cardOf("Operator");
        fireEvent.click(screen.getByRole("button", { name: /(New|Create).*role/i }));
        fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Builder" } });
        fireEvent.click(screen.getByLabelText("Only those with these tags"));
        fireEvent.click(screen.getByLabelText(/^Editor/));
        expect(screen.queryByText("Only those with these tags")).toBeNull();
        fireEvent.change(screen.getByRole("combobox", { name: "Operate tabs" }), { target: { value: "run" } });
        fireEvent.click(screen.getByRole("switch", { name: "FEM models" })); // (and with them, to edit them)
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() => expect(api.saveGroupRole).toHaveBeenCalled());
        expect(api.saveGroupRole.mock.calls[0][2]).toEqual({
            name: "Builder",
            description: "",
            base: "Editor",
            permissions: { slideTags: null, simulators: true, chat: true, actions: null, femModels: false, viewTabs: "edit", operateTabs: "run", femModelsEdit: false },
        });
        await cardOf("Operator");
    });

    it("does not change what a role with members starts from", async () => {
        render(<RolesContainer groupsManaged={groups} />);
        fireEvent.click(within(await cardOf("Operator")).getByRole("button", { name: /Edit/ }));
        expect(screen.getByLabelText(/^Editor/)).toBeDisabled();
    });

    it("gives a member a role of the group with the one that it starts from", () => {
        expect(memberRoleBody("role:Viewer:r1")).toEqual({ roleInGroup: "Viewer", roleId: "r1" });
        expect(memberRoleBody("role:Editor:r2")).toEqual({ roleInGroup: "Editor", roleId: "r2" });
        expect(memberRoleBody("Editor")).toEqual({ roleInGroup: "Editor", roleId: null });
    });
});
