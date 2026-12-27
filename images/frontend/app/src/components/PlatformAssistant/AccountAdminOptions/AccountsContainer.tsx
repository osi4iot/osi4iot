// Platform admin → Accounts: all of them, made, changed and deleted by the administrator of the platform (ofPlatform).
// Account admin → Accounts managed: those the user administers, which lead to their users.
import { FC, useCallback, useState } from "react";
import { Form, Formik } from "formik";
import { Briefcase, Building, Landmark, Pencil, Trash2, Users } from "lucide-react";
import { toast } from "react-toastify";
import { useNavigate } from "react-router";
import { reloadTable, usePersistentState } from "../../../state";
import FormButtons from "../../Tools/FormButtons";
import FormikControl from "../../Tools/FormikControl";
import FormTitle from "../../Tools/FormTitle";
import { ControlsContainer, FormCard } from "../../Tools/FormTools";
import CardList, { CardSort, CardView } from "../Utils/CardList";
import { CardButton } from "../Utils/cardActions";
import { byText, CARD_COLORS, newestFirst } from "../Utils/cardModel";
import { ACCOUNT_ADMIN_OPTIONS, PLATFORM_ASSISTANT_ROUTES } from "../Utils/platformAssistantOptions";
import { useAdminApi } from "../Utils/useAdminApi";
import { ACCOUNT_CHOSEN, accountSchema, IAccount } from "./accountModel";
import ConfirmDelete from "./ConfirmDelete";

const SORTS: CardSort<IAccount>[] = [{ label: "By name", compare: byText((a) => a.name) }, newestFirst()];
const reload = () => reloadTable("accounts");
const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

const AccountForm: FC<{ account: IAccount | null; onDone: () => void }> = ({ account, onDone }) => {
    const { send } = useAdminApi();
    const [busy, setBusy] = useState(false);
    const save = async (values: { name: string; acronym: string }) => {
        setBusy(true);
        const data = accountSchema.cast(values);
        const answer = account ? await send("patch", `account/${account.id}`, data) : await send("post", "account", data);
        setBusy(false);
        if (answer.problem) return void toast.error(answer.problem);
        toast.success(answer.data?.message);
        reload();
        onDone();
    };
    return (
        <>
            <FormTitle isSubmitting={busy}>{account ? "Edit account" : "New account"}</FormTitle>
            <FormCard>
                <Formik initialValues={{ name: account?.name ?? "", acronym: account?.acronym ?? "" }} validationSchema={accountSchema} onSubmit={save}>
                    {(formik) => (
                        <Form>
                            <ControlsContainer>
                                <FormikControl control="input" label="Account name" name="name" type="text" />
                                <FormikControl control="input" label="Account acronym" name="acronym" type="text" />
                                {!account && <p>Then give it its administrators, in Users, and its first site, before its organizations.</p>}
                            </ControlsContainer>
                            <FormButtons
                                onCancel={(e: { preventDefault: () => void }) => {
                                    e.preventDefault();
                                    onDone();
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

const AccountsContainer: FC<{ accounts: IAccount[]; ofPlatform?: boolean }> = ({ accounts, ofPlatform = false }) => {
    const navigate = useNavigate();
    const [form, setForm] = useState<{ account: IAccount | null } | null>(null);
    const [, setChosen] = usePersistentState<number | null>(ACCOUNT_CHOSEN, null);
    const [, setSection] = usePersistentState<string>("account.optionToShow", ACCOUNT_ADMIN_OPTIONS.ACCOUNTS_MANAGED);

    const card = useCallback(
        (a: IAccount): CardView => ({
            title: a.name,
            subtitle: a.acronym,
            icon: <Briefcase size={22} />,
            color: CARD_COLORS.violet,
            lines: [
                { icon: <Landmark size={14} />, text: count(a.numOrganizations, "organization") },
                ...(a.isMain ? [] : [{ icon: <Building size={14} />, text: count(a.numSites, "site") }]),
                { icon: <Users size={14} />, text: count(a.numUsers, "user") },
            ],
            tags: a.isMain ? [{ label: "Main", color: CARD_COLORS.teal, title: "That of the platform: only its main organization, without sites" }] : [],
            actions: (
                <>
                    <CardButton
                        type="button"
                        onClick={() => {
                            setChosen(a.id);
                            setSection(ACCOUNT_ADMIN_OPTIONS.USERS);
                            if (ofPlatform) navigate(PLATFORM_ASSISTANT_ROUTES.ACCOUNT_ADMIN);
                        }}
                    >
                        <Users size={14} /> Users
                    </CardButton>
                    {ofPlatform && (
                        <CardButton type="button" onClick={() => setForm({ account: a })}>
                            <Pencil size={14} /> Edit
                        </CardButton>
                    )}
                    {ofPlatform && !a.isMain && (
                        <ConfirmDelete
                            path={`account/${a.id}`}
                            title="DELETE ACCOUNT"
                            question={`Are you sure to delete the account ${a.name}?`}
                            consequences="Its organizations and sites have to be deleted first. Its users stay in the platform."
                            onDone={reload}
                        >
                            <Trash2 size={14} /> Delete
                        </ConfirmDelete>
                    )}
                </>
            ),
        }),
        [ofPlatform, navigate, setChosen, setSection],
    );

    if (form) return <AccountForm account={form.account} onDone={() => setForm(null)} />;
    return (
        <CardList
            title={ofPlatform ? "Accounts" : "Accounts managed"}
            items={accounts}
            keyOf={(a) => a.id}
            card={card}
            sorts={SORTS}
            itemName="account"
            reload={reload}
            onCreate={ofPlatform ? () => setForm({ account: null }) : undefined}
        />
    );
};

export default AccountsContainer;
