import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const http = { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() };
vi.mock("../../../tools/axiosIntance", () => ({ getAxiosInstance: () => http }));
const auth = { accessToken: "a", refreshToken: "r" };
const dispatch = vi.fn();
vi.mock("../../../contexts/authContext", () => ({ useAuthState: () => auth, useAuthDispatch: () => dispatch, logout: vi.fn() }));
const role = { platformAdmin: true };
vi.mock("../../../state", async () => {
    const { usePersistentState, useUiStore } = await vi.importActual<typeof import("../../../state/uiStore")>("../../../state/uiStore");
    return { usePersistentState, useUiStore, useTable: () => [], useIsPlatformAdmin: () => role.platformAdmin, reloadTable: vi.fn(), reloadTables: vi.fn() };
});
const navigate = vi.fn();
vi.mock("react-router", () => ({ useNavigate: () => navigate }));
vi.mock("react-toastify", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("../../Tools/DeleteModal", () => ({ default: (_t: string, _q: string, _c: string, action: (hide: () => void) => void) => [() => action(() => {})] }));

import { useUiStore } from "../../../state/uiStore";
import AccountsContainer from "./AccountsContainer";
import AccountUsersContainer from "./AccountUsersContainer";
import { accountSchema, accountUsersSchema, EMPTY_PERSON, IAccount, withChosen } from "./accountModel";

const account = (id: Id, name: string, isMain = false): IAccount => ({
    id, accountUid: `u${id}`, name, acronym: name.toUpperCase(), isMain, numOrganizations: 1, numSites: 2, numUsers: 3, created: "",
});
const accounts = [account("1", "Main", true), account("2", "Acme")];
const user = (userId: Id, firstName: string, more = {}) => ({
    accountId: "1", userId, firstName, surname: "S", login: `login${userId}`, email: `u${userId}@x.org`, roleInAccount: "Member", isPlatformAdmin: false, numOrganizations: 1, lastSeenAtAge: "2d", ...more,
});
const urlOf = (f: ReturnType<typeof vi.fn>) => String(f.mock.calls.at(-1)?.[0]).split("/admin_api/")[1];

beforeEach(() => {
    role.platformAdmin = true;
    useUiStore.getState().reset();
    Object.values(http).forEach((f) => f.mockReset().mockResolvedValue({ data: { message: "ok" } }));
    http.get.mockResolvedValue({ data: [user("7", "Ana", { roleInAccount: "Admin" }), user("8", "Bo")] });
});

describe("the accounts", () => {
    it("are made by the administrator of the platform; the main one is not deleted", async () => {
        render(<AccountsContainer accounts={accounts} ofPlatform />);
        expect(screen.getAllByRole("button", { name: "Edit" })).toHaveLength(2);
        expect(screen.getAllByRole("button", { name: "Delete" })).toHaveLength(1);
        fireEvent.click(screen.getAllByRole("button", { name: "Users" })[0]);
        expect(navigate).toHaveBeenCalledWith("/platform_assistant/account");
        await act(async () => fireEvent.click(screen.getByRole("button", { name: "Delete" })));
        expect(urlOf(http.delete)).toBe("account/2");
        fireEvent.click(screen.getByRole("button", { name: "New account" }));
        fireEvent.change(document.querySelector("input[name=name]")!, { target: { value: " Acme 2 " } });
        fireEvent.change(document.querySelector("input[name=acronym]")!, { target: { value: "AC2" } });
        await act(async () => fireEvent.submit(document.querySelector("form")!));
        await waitFor(() => expect(http.post).toHaveBeenCalled());
        expect(http.post.mock.calls[0][1]).toEqual({ name: "Acme 2", acronym: "AC2" });
    });
    it("that one manages lead to their users, and are not changed", () => {
        navigate.mockClear();
        render(<AccountsContainer accounts={accounts} />);
        expect(screen.queryByRole("button", { name: "New account" })).toBeNull();
        expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
        fireEvent.click(screen.getAllByRole("button", { name: "Users" })[0]); // (by name: Acme)
        expect(useUiStore.getState().values).toMatchObject({ "account.chosen": "2", "account.optionToShow": "Account users" });
        expect(navigate).not.toHaveBeenCalled();
    });
    it("have the names and acronyms admin_api admits", () => {
        expect(accountSchema.isValidSync({ name: "A", acronym: "A B-1" })).toBe(true);
        expect(accountSchema.isValidSync({ name: "  ", acronym: "A" })).toBe(false);
        expect(accountSchema.isValidSync({ name: "A", acronym: "-A" })).toBe(false);
    });
});

describe("the users of an account", () => {
    it("are those of the account chosen, and the platform names its administrators", async () => {
        render(<AccountUsersContainer accounts={accounts} />);
        await screen.findByText("Ana S");
        expect(urlOf(http.get)).toBe("account/1/users");
        await act(async () => fireEvent.click(screen.getByRole("button", { name: "Make admin" })));
        expect(urlOf(http.patch)).toBe("account/1/user/8");
        expect(http.patch.mock.calls[0][1]).toEqual({ role: "Admin" });
        await act(async () => void fireEvent.change(screen.getByLabelText("Account"), { target: { value: "2" } }));
        expect(urlOf(http.get)).toBe("account/2/users");
    });
    it("their administrators are not changed nor removed by one of the account", async () => {
        role.platformAdmin = false;
        render(<AccountUsersContainer accounts={[accounts[0]]} />);
        await screen.findByText("Ana S");
        expect(screen.queryByRole("button", { name: /Make/ })).toBeNull();
        expect(screen.getAllByRole("button", { name: "Remove" })).toHaveLength(1);
        await act(async () => fireEvent.click(screen.getByRole("button", { name: "Remove" })));
        expect(urlOf(http.delete)).toBe("account/1/user/8");
    });
    it("are added with their data, or chosen among the known ones", () => {
        const person = { ...EMPTY_PERSON, firstName: "A", surname: "B", email: "a@x.org" };
        expect(accountUsersSchema.isValidSync({ users: [person] })).toBe(true);
        expect(accountUsersSchema.isValidSync({ users: [EMPTY_PERSON] })).toBe(false);
        expect(accountUsersSchema.isValidSync({ users: [{ ...person, password: "short" }] })).toBe(false);
        expect(withChosen([EMPTY_PERSON], [person])).toEqual([person]);
        expect(withChosen([person], [{ ...person, email: "A@x.org" }, { ...person, email: "c@x.org" }]).map((p) => p.email)).toEqual(["a@x.org", "c@x.org"]);
    });
});
