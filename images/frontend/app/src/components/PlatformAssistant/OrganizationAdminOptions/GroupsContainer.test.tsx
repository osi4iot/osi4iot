import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const auth = { accessToken: "a", refreshToken: "r" };
vi.mock("../../../contexts/authContext", () => ({ useAuthState: () => auth, useAuthDispatch: () => vi.fn(), logout: vi.fn() }));
const NONE: unknown[] = [];
const main = { id: "1", name: "Main", acronym: "MAIN", role: "Main" };
const plant = { id: "5", name: "Plant", acronym: "PLANT", role: "Generic" };
const tables: Record<string, unknown[]> = {};
vi.mock("../../../state", () => ({ useTable: (name: string) => tables[name] ?? NONE, reloadTable: vi.fn() }));
vi.mock("./CreateGroup", async (original) => {
    const { default: Form, ...rest } = await original<typeof import("./CreateGroup")>();
    return { ...rest, default: (p: React.ComponentProps<typeof Form>) => <><pre>{JSON.stringify([p.initialGroupData, p.orgsManagedTable])}</pre><Form {...p} /></> };
});
vi.mock("./GroupPlacesField", () => ({ default: () => null }));
vi.mock("./EditGroup", async () => {
    const { useGroupInputData } = await import("../../../contexts/groupsOptions");
    return {
        default: ({ backToTable }: { backToTable: () => void }) => (
            <>
                <pre>{JSON.stringify(useGroupInputData())}</pre>
                <button onClick={backToTable}>back</button>
            </>
        ),
    };
});

import { ModalProvider } from "react-modal-hook";
import { GroupsProvider } from "../../../contexts/groupsOptions";
import { resetSectionStores } from "../../../state/createSectionStore";
import GroupsContainer from "./GroupsContainer";

const group = {
    id: "7", orgId: "1", name: "Elastic", acronym: "ELAS", groupUid: "u", telegramInvitationLink: "", telegramChatId: "",
    natsAccessControl: "Sub", gpuUsageEnabled: false, llmEnabled: true, ragEnabled: false, featureIndex: 1, isOrgDefaultGroup: "Generic",
};
const open = (natsAccessControl: string | null) =>
    act(async () => {
        render(
            <ModalProvider><GroupsProvider>
                <GroupsContainer groups={[{ ...group, natsAccessControl }] as never} refreshGroups={vi.fn()} />
            </GroupsProvider></ModalProvider>,
        );
    });
const edit = () => {
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    return JSON.parse(document.querySelector("pre")!.textContent!);
};

it("shows and edits the values of the group", async () => {
    await open("Sub");
    expect(screen.getByText("NATS: subscribe only")).toBeTruthy();
    expect(edit()).toMatchObject({ natsAccessControl: "Sub", gpuUsageEnabled: false, llmEnabled: true });
});

it("proposes Pub & Sub for a group without access control", async () => {
    await open(null);
    expect(edit().natsAccessControl).toBe("Pub & Sub");
});

beforeEach(() => {
    resetSectionStores();
    tables.orgsManaged = [main, plant];
});

it("creates a group after having edited another", async () => {
    await open("Sub");
    edit();
    fireEvent.click(screen.getByText("back"));
    fireEvent.click(screen.getByRole("button", { name: "New group" }));
    expect(document.querySelector<HTMLInputElement>('input[name="name"]')!.value).toBe("");
});

it("a new group is of the first organization managed, and never of the main one", async () => {
    await open("Sub");
    fireEvent.click(screen.getByRole("button", { name: "New group" }));
    const [data, orgs] = JSON.parse(document.querySelector("pre")!.textContent!);
    expect(data).toMatchObject({ orgId: "5", orgAcronym: "PLANT" });
    expect(orgs.map((o: { id: Id }) => o.id)).toEqual(["5"]);
});

it("whoever only has the main organization makes no groups", async () => {
    tables.orgsManaged = [main];
    await open("Sub");
    expect(screen.queryByRole("button", { name: "New group" })).toBeNull();
});
