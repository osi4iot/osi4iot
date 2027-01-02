import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ listGroupRoles: vi.fn(), readRoleOptions: vi.fn(), saveGroupRole: vi.fn(), deleteGroupRole: vi.fn(), copyGroupRole: vi.fn(), readRoleGraph: vi.fn() }));
vi.mock("./groupRolesApi", () => api);
vi.mock("react-toastify", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));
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
    permissions: { slideTags: ["Operation"], simulators: true, chat: false, actions: ["wind"], femModels: false, viewTabs: "hidden", operateTabs: "hidden", femModelsEdit: false, byFolders: false, restOfGroup: "hidden" },
    folders: [],
    members: ["eva"],
    ...over,
});

describe("The roles of a group", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        api.listGroupRoles.mockResolvedValue([role({}), role({ id: "r2" as Id, name: "Visitor", members: [] })]);
        api.readRoleOptions.mockResolvedValue({
            tags: [
                { tag: "Design", digitalTwin: "Yard" },
                { tag: "Operation", digitalTwin: "Yard" },
            ],
            actions: [
                { name: "wind", description: "The wind", minRole: "Editor", digitalTwin: "Yard" },
                { name: "wipe", description: "", minRole: "Admin", digitalTwin: "Yard" },
            ],
        });
        api.readRoleGraph.mockResolvedValue({
            groupId: "g1",
            edges: [],
            nodes: [
                { nodeUid: "north", kind: "folder", name: "North", parentUid: null, position: 0, props: {} },
                { nodeUid: "inner", kind: "folder", name: "Inner", parentUid: "north", position: 0, props: {} },
                { nodeUid: "south", kind: "folder", name: "South", parentUid: null, position: 1, props: {} },
                { nodeUid: "a1", kind: "asset", name: "Crane", parentUid: "north", position: 1, props: {} },
                { nodeUid: "a2", kind: "asset", name: "Pump", parentUid: "inner", position: 0, props: {} },
                { nodeUid: "a3", kind: "asset", name: "Tank", parentUid: "south", position: 0, props: {} },
                { nodeUid: "sub", kind: "folder", name: "Parts of the crane", parentUid: "a1", position: 0, props: {} },
                { nodeUid: "a4", kind: "asset", name: "Loose", parentUid: null, position: 2, props: {} },
            ],
        });
        for (const change of [api.saveGroupRole, api.deleteGroupRole, api.copyGroupRole]) change.mockResolvedValue({ message: "done" });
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
            { name: "Guard", description: "", base: "Viewer", permissions: { slideTags: ["Design", "Night"], simulators: true, chat: false, actions: ["wind"], femModels: true, viewTabs: "hidden", operateTabs: "hidden", femModelsEdit: false, byFolders: false, restOfGroup: "hidden" }, folders: [] },
        ]);
        await cardOf("Operator");
    });

    it("groups the tags and the actions by the asset of their digital twin", async () => {
        const action = (name: string, digitalTwin: string, minRole = "Editor") => ({ name, description: `${name} it`, minRole, digitalTwin });
        api.readRoleOptions.mockResolvedValue({ tags: [{ tag: "Site", digitalTwin: "Yard" }, { tag: "Loads", digitalTwin: "Yard" }, { tag: "Site", digitalTwin: "Roof" }], actions: [action("wind", "Yard"), action("flood", "Yard"), action("wind", "Roof", "Admin")] });
        api.listGroupRoles.mockResolvedValue([role({ permissions: { ...role({}).permissions, actions: ["old"] } })]);
        render(<RolesContainer groupsManaged={groups} />);
        fireEvent.click(within(await cardOf("Operator")).getByRole("button", { name: /Edit/ }));
        const inFieldset = (legend: string, name: string) => within(within(screen.getByRole("group", { name: legend })).getByRole("group", { name }));
        fireEvent.click(inFieldset("Slides", "Yard").getByLabelText(/^Site/));
        expect(inFieldset("Slides", "Roof").getByLabelText(/^Site/)).toBeChecked();
        expect(inFieldset("Slides", "Yard").getByLabelText("Loads")).not.toBeChecked();
        expect(inFieldset("Slides", "No slide has them now").getByLabelText("Operation")).toBeChecked();
        const inTwin = (name: string) => inFieldset("Actions", name);
        expect(inTwin("Yard").getAllByRole("checkbox")).toHaveLength(2);
        expect(inTwin("Yard").getByLabelText(/^wind/).closest("label")).toHaveTextContent("wind it · Also given in Roof");
        expect(inTwin("Roof").getByLabelText(/^wind/).closest("label")).toHaveTextContent("Only for administrators · Also given in Yard");
        expect(inTwin("No digital twin has them now").getByLabelText("old")).toBeChecked();
        fireEvent.click(inTwin("Yard").getByLabelText(/^wind/));
        expect(inTwin("Roof").getByLabelText(/^wind/)).toBeChecked();
        expect(inTwin("Yard").getByLabelText(/^flood/)).not.toBeChecked();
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
            permissions: { slideTags: null, simulators: true, chat: true, actions: null, femModels: false, viewTabs: "edit", operateTabs: "run", femModelsEdit: false, byFolders: false, restOfGroup: "hidden" },
            folders: [],
        });
        await cardOf("Operator");
    });

    it("gives a level to the folders of the group, which those inside take", async () => {
        api.saveGroupRole.mockResolvedValue({ message: "done", warning: "It is near the limit" });
        render(<RolesContainer groupsManaged={groups} />);
        await cardOf("Operator");
        fireEvent.click(screen.getByRole("button", { name: /(New|Create).*role/i }));
        fireEvent.change(screen.getByLabelText("Name"), { target: { value: "North team" } });
        fireEvent.click(screen.getByLabelText(/^Editor/));
        fireEvent.click(screen.getByLabelText("Only in some folders of its assets"));
        expect(screen.queryByLabelText("Folder Parts of the crane")).toBeNull();
        fireEvent.change(screen.getByLabelText("Folder North"), { target: { value: "edit" } });
        expect(within(screen.getByLabelText("Folder Inner")).getByRole("option", { name: "As above (Edit)" })).toBeInTheDocument();
        expect(screen.getByRole("status")).toHaveTextContent("Of the 4 assets of the group, it edits 2, only sees 0 and does not know of 2.");
        fireEvent.change(screen.getByLabelText("Folder Inner"), { target: { value: "hidden" } });
        fireEvent.change(screen.getByLabelText("The rest of the group"), { target: { value: "see" } });
        expect(screen.getByRole("status")).toHaveTextContent("it edits 1, only sees 2 and does not know of 1.");
        fireEvent.click(screen.getByRole("button", { name: "Save" }));
        await waitFor(() => expect(toast.warning).toHaveBeenCalledWith("It is near the limit"));
        expect(api.saveGroupRole.mock.calls[0][2]).toMatchObject({
            permissions: { byFolders: true, restOfGroup: "see" },
            folders: [{ nodeUid: "north", level: "edit" }, { nodeUid: "inner", level: "hidden" }],
        });
    });

    it("says the folders of a role, and that a copy goes without them", async () => {
        const byFolders = role({ base: "Editor", folders: [{ nodeUid: "north", level: "edit" }, { nodeUid: "inner", level: "see" }] });
        api.listGroupRoles.mockResolvedValue([{ ...byFolders, permissions: { ...byFolders.permissions, byFolders: true } }]);
        render(<RolesContainer groupsManaged={groups} />);
        const operator = await cardOf("Operator");
        expect(operator).toHaveTextContent("Edit: North · See: Inner · Hidden: the rest of the group");
        fireEvent.click(within(operator).getByRole("button", { name: /Copy/ }));
        expect(screen.getByRole("alertdialog")).toHaveTextContent("the copy sees nothing until you give it some there");
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        fireEvent.click(within(operator).getByRole("button", { name: /Edit/ }));
        // (nobody edits with a role that starts from Viewer)
        fireEvent.click(screen.getByLabelText("Only in some folders of its assets"));
        expect(within(screen.getByLabelText("Folder Inner")).getAllByRole("option")).toHaveLength(4);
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
