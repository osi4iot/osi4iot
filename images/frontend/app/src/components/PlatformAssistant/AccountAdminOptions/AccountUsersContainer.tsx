// Account admin → Account users: those of the account chosen. Who administers it is decided by the administrator of the
// platform; the data and the password of a user are not changed here, as it may be of other accounts too.
import { FC, useCallback, useEffect, useMemo, useState } from "react";
import { Form, Formik } from "formik";
import { Landmark, ShieldCheck, UserMinus, UserRound } from "lucide-react";
import { toast } from "react-toastify";
import { reloadTables, useIsPlatformAdmin, usePersistentState } from "../../../state";
import elaspsedTimeFormat from "../../../tools/elapsedTimeFormat";
import FormButtons from "../../Tools/FormButtons";
import FormikControl from "../../Tools/FormikControl";
import FormTitle from "../../Tools/FormTitle";
import { ControlsContainer, FormCard } from "../../Tools/FormTools";
import Loader from "../../Tools/Loader";
import SelectGlobalUsers from "../PlatformAdminOptions/SelectGlobalUsers";
import CardList, { CardFilter, CardView } from "../Utils/CardList";
import { CardButton } from "../Utils/cardActions";
import { CARD_COLORS } from "../Utils/cardModel";
import { PERSON_SORTS, personCard, personName } from "../Utils/personCard";
import { useAdminApi } from "../Utils/useAdminApi";
import { ACCOUNT_CHOSEN, AccountRole, accountUsersSchema, EMPTY_PERSON, IAccount, IAccountUser, PersonInput, withChosen } from "./accountModel";
import ConfirmDelete from "./ConfirmDelete";

const ROLES = [
    { label: "Member", value: "Member" },
    { label: "Administrator of the account", value: "Admin" },
];
const FILTERS: CardFilter<IAccountUser>[] = [
    {
        label: "Role",
        all: "All the users",
        options: [{ value: "Admin", label: "Account admins" }],
        matches: (u, value) => u.roleInAccount === value,
    },
];

interface UsersInput {
    role: AccountRole;
    users: PersonInput[];
}

const AddUsers: FC<{ account: IAccount; onDone: () => void; onCancel: () => void }> = ({ account, onDone, onCancel }) => {
    const { send } = useAdminApi();
    const isPlatformAdmin = useIsPlatformAdmin();
    const [input, setInput] = useState<UsersInput>({ role: "Member", users: [EMPTY_PERSON] });
    const [choosing, setChoosing] = useState(false);
    const [busy, setBusy] = useState(false);
    const save = async (values: UsersInput) => {
        setBusy(true);
        const answer = await send("post", `account/${account.id}/users`, isPlatformAdmin ? values : { users: values.users });
        setBusy(false);
        if (answer.problem) return void toast.error(answer.problem);
        toast.success(answer.data?.message);
        onDone();
    };
    if (choosing)
        return (
            <SelectGlobalUsers
                backToCreate={() => setChoosing(false)}
                setSelectedUsersArray={(chosen) => setInput((now) => ({ ...now, users: withChosen(now.users, chosen) }))}
            />
        );
    return (
        <>
            <FormTitle isSubmitting={busy}>Add users to {account.name}</FormTitle>
            <FormCard>
                <Formik initialValues={input} validationSchema={accountUsersSchema} onSubmit={save}>
                    {(formik) => (
                        <Form>
                            <ControlsContainer>
                                {isPlatformAdmin && <FormikControl control="select" label="Role in the account" name="role" options={ROLES} type="text" />}
                                <FormikControl
                                    control="inputArray"
                                    label="Users"
                                    name="users"
                                    labelArray={["First name *", "Surname *", "Email *", "Username", "Password"]}
                                    nameArray={["firstName", "surname", "email", "login", "password"]}
                                    typeArray={["text", "text", "email", "text", "password"]}
                                    addLabel="user"
                                    selectLabel="user"
                                    goToSelect={() => {
                                        setInput(formik.values);
                                        setChoosing(true);
                                    }}
                                />
                            </ControlsContainer>
                            <FormButtons
                                onCancel={(e: { preventDefault: () => void }) => {
                                    e.preventDefault();
                                    onCancel();
                                }}
                                isValid={formik.isValid}
                                isSubmitting={formik.isSubmitting}
                            />
                        </Form>
                    )}
                </Formik>
            </FormCard>
        </>
    );
};

const AccountUsersContainer: FC<{ accounts: IAccount[] }> = ({ accounts }) => {
    const { send } = useAdminApi();
    const isPlatformAdmin = useIsPlatformAdmin();
    const [chosen, setChosen] = usePersistentState<number | null>(ACCOUNT_CHOSEN, null);
    const account = accounts.find((a) => a.id === chosen) ?? accounts[0];
    const accountId = account?.id;
    // (with its account: the answer of one chosen before is not shown as that of another)
    const [loaded, setLoaded] = useState<{ accountId: number; users: IAccountUser[] } | null>(null);
    const [adding, setAdding] = useState(false);
    const [version, setVersion] = useState(0);

    useEffect(() => {
        if (accountId === undefined) return;
        let mounted = true;
        void send<IAccountUser[]>("get", `account/${accountId}/users`).then((answer) => {
            if (!mounted) return;
            if (answer.problem) toast.error(answer.problem);
            const users = (answer.data ?? []).map((u) => ({ ...u, lastSeenAtAge: elaspsedTimeFormat(u.lastSeenAtAge) }));
            setLoaded({ accountId, users });
        });
        return () => {
            mounted = false;
        };
    }, [send, accountId, version]);

    const refresh = useCallback(() => setVersion((n) => n + 1), []);
    const changed = useCallback(() => {
        refresh();
        reloadTables(["accounts", "globalUsers", "orgUsers", "selectOrgUsers", "groupMembers", "orgsMembership", "groupsMembership"]);
    }, [refresh]);

    const card = useCallback(
        (u: IAccountUser): CardView => {
            const path = `account/${u.accountId}/user/${u.userId}`;
            const isAdmin = u.roleInAccount === "Admin";
            const changeRole = async () => {
                const answer = await send("patch", path, { role: isAdmin ? "Member" : "Admin" });
                if (answer.problem) toast.error(answer.problem);
                else toast.success(answer.data?.message);
                changed();
            };
            const person = personCard(u);
            return {
                ...person,
                lines: [...(person.lines ?? []), { icon: <Landmark size={14} />, text: `${u.numOrganizations} organization${u.numOrganizations === 1 ? "" : "s"}` }],
                tags: [
                    ...(isAdmin ? [{ label: "Account admin", color: CARD_COLORS.violet }] : []),
                    ...(u.isPlatformAdmin ? [{ label: "Platform admin", color: CARD_COLORS.amber }] : []),
                ],
                actions: (isPlatformAdmin || (!isAdmin && !u.isPlatformAdmin)) && (
                    <>
                        {isPlatformAdmin && (
                            <CardButton type="button" onClick={() => void changeRole()}>
                                {isAdmin ? <UserRound size={14} /> : <ShieldCheck size={14} />} {isAdmin ? "Make member" : "Make admin"}
                            </CardButton>
                        )}
                        <ConfirmDelete
                            path={path}
                            title="REMOVE FROM THE ACCOUNT"
                            question={`Are you sure to remove ${personName(u)}?`}
                            consequences="The user leaves the organizations and groups of this account, and stays in the platform and in its other accounts."
                            onDone={changed}
                        >
                            <UserMinus size={14} /> Remove
                        </ConfirmDelete>
                    </>
                ),
            };
        },
        [send, changed, isPlatformAdmin],
    );

    const chooser = useMemo(
        () =>
            accounts.length > 1 && (
                <select aria-label="Account" value={accountId} onChange={(e) => setChosen(Number(e.target.value))}>
                    {accounts.map((a) => (
                        <option key={a.id} value={a.id}>
                            {a.name}
                        </option>
                    ))}
                </select>
            ),
        [accounts, accountId, setChosen],
    );

    if (!account) return null;
    if (adding)
        return (
            <AddUsers
                account={account}
                onCancel={() => setAdding(false)}
                onDone={() => {
                    setAdding(false);
                    changed();
                }}
            />
        );
    if (loaded?.accountId !== accountId) return <Loader />;
    return (
        <CardList
            title={`Users of ${account.name}`}
            items={loaded.users}
            keyOf={(u) => u.userId}
            card={card}
            sorts={PERSON_SORTS}
            filters={FILTERS}
            itemName="user"
            reload={refresh}
            onCreate={() => setAdding(true)}
            extraButtons={chooser}
        />
    );
};

export default AccountUsersContainer;
