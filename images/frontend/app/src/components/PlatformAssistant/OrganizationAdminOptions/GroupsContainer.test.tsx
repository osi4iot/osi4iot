import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const auth = { accessToken: "a", refreshToken: "r" };
vi.mock("../../../contexts/authContext", () => ({ useAuthState: () => auth, useAuthDispatch: () => vi.fn(), logout: vi.fn() }));
vi.mock("../../../state", () => ({ useTable: () => [], reloadTable: vi.fn() }));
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
import GroupsContainer from "./GroupsContainer";

const group = {
    id: 7, orgId: 1, name: "Elastic", acronym: "ELAS", folderPermission: "Viewer", groupUid: "u", telegramInvitationLink: "", telegramChatId: "",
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
    const icons = screen.getAllByRole("row")[1].querySelectorAll("svg");
    fireEvent.click(icons[0]);
    return JSON.parse(document.querySelector("pre")!.textContent!);
};

it("shows and edits the values of the group, whatever columns are hidden", async () => {
    await open("Sub");
    expect(screen.getByText("Sub")).toBeTruthy();
    expect(edit()).toMatchObject({ natsAccessControl: "Sub", gpuUsageEnabled: false, llmEnabled: true });
});

it("proposes Pub & Sub for a group without access control", async () => {
    await open(null);
    expect(edit().natsAccessControl).toBe("Pub & Sub");
});

it("creates a group after having edited another", async () => {
    await open("Sub");
    edit();
    fireEvent.click(screen.getByText("back"));
    fireEvent.click(screen.getByText((_, e) => e?.tagName === "BUTTON" && /group/i.test(e.textContent ?? "")));
    expect(document.querySelector<HTMLInputElement>('input[name="name"]')!.value).toBe("");
});
