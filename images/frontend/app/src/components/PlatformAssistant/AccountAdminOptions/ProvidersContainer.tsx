// Account admin → Providers: the LLM providers and the keys of the data providers of the account chosen, which pays them
// (docs/arquitectura_cuentas.md §15). What each organization may use of them is said in its form. A key is written once:
// admin_api keeps it encrypted and shows only its last 4 characters.
import { FC, useCallback, useEffect, useMemo, useState } from "react";
import { Form, Formik } from "formik";
import { BrainCircuit, CloudSun, KeyRound, Landmark, Link as LinkIcon, Pencil, Trash2 } from "lucide-react";
import { toast } from "react-toastify";
import styled from "styled-components";
import * as Yup from "yup";
import { usePersistentState } from "../../../state";
import FormButtons from "../../Tools/FormButtons";
import FormikControl from "../../Tools/FormikControl";
import FormTitle from "../../Tools/FormTitle";
import { ControlsContainer, FormCard } from "../../Tools/FormTools";
import Loader from "../../Tools/Loader";
import { panelColors as c } from "../DigitalTwin3DViewer/AssistantPanel/controls";
import CardList, { CardSort, CardView } from "../Utils/CardList";
import { CardButton } from "../Utils/cardActions";
import { byText, CARD_COLORS } from "../Utils/cardModel";
import { GEO_PROVIDER_HELP, IGeoProviderKey, ILlmProvider, isDefaultLlmProviderUrl, LLM_PROVIDER_DEFAULT_URLS, LLM_PROVIDER_TYPE_OPTIONS } from "../Utils/llmProviders";
import { useAdminApi } from "../Utils/useAdminApi";
import { ACCOUNT_CHOSEN, IAccount } from "./accountModel";
import ConfirmDelete from "./ConfirmDelete";

const Hint = styled.p`
    margin: 0 0 12px 3px;
    font-size: 12px;
    color: ${c.textMuted};

    a {
        color: ${c.accentText};
    }
`;

const typeLabel = (type: string) => LLM_PROVIDER_TYPE_OPTIONS.find((o) => o.value === type)?.label ?? type;
const usedBy = (organizations: string[]) => (organizations.length ? `Used by ${organizations.join(", ")}` : "No organization may use it yet");
const keyText = (keyEnd?: string) => (keyEnd ? `••••${keyEnd}` : "Without a key");

interface FormProps {
    account: IAccount;
    onDone: () => void;
    onCancel: () => void;
}

const cancel = (onCancel: () => void) => (e: { preventDefault: () => void }) => {
    e.preventDefault();
    onCancel();
};

const LlmProviderForm: FC<FormProps & { provider?: ILlmProvider }> = ({ account, provider, onDone, onCancel }) => {
    const { send } = useAdminApi();
    const [busy, setBusy] = useState(false);
    const initial = { name: provider?.name ?? "", type: provider?.type ?? "openai", url: provider?.url ?? LLM_PROVIDER_DEFAULT_URLS.openai, key: "" };
    // the key saved is only for its address; Ollama works without one
    const needsKey = (type: string, url: string) => type !== "ollama" && (!provider?.keyEnd || type !== provider.type || url.trim().replace(/\/+$/, "") !== provider.url);
    const schema = Yup.object().shape({
        name: Yup.string().trim().max(80, "The maximum number of characters allowed is 80").required("Required"),
        url: Yup.string().trim().max(255, "The maximum number of characters allowed is 255").required("Required"),
        key: Yup.string().when(["type", "url"], ([type, url], s) => (needsKey(type ?? "", url ?? "") ? s.required("Required") : s)),
    });
    const save = async (values: typeof initial) => {
        setBusy(true);
        const answer = await send(provider ? "put" : "post", `account/${account.id}/llm_provider${provider ? `/${provider.id}` : ""}`, values);
        setBusy(false);
        if (answer.problem) return void toast.error(answer.problem);
        toast.success(answer.data?.message);
        onDone();
    };
    return (
        <>
            <FormTitle isSubmitting={busy}>{provider ? `Edit ${provider.name}` : `New LLM provider of ${account.name}`}</FormTitle>
            <FormCard>
                <Formik initialValues={initial} validationSchema={schema} onSubmit={save}>
                    {(formik) => (
                        <Form>
                            <ControlsContainer>
                                <FormikControl control="input" label="Name" name="name" type="text" autoFocus />
                                <FormikControl
                                    control="select"
                                    label="Type"
                                    name="type"
                                    options={LLM_PROVIDER_TYPE_OPTIONS}
                                    type="text"
                                    onChange={(e: { value: string }) => {
                                        void formik.setFieldValue("type", e.value);
                                        // its usual URL, unless one was written
                                        if (isDefaultLlmProviderUrl(formik.values.url)) void formik.setFieldValue("url", LLM_PROVIDER_DEFAULT_URLS[e.value] ?? "");
                                    }}
                                />
                                <FormikControl control="input" label="URL" name="url" type="text" />
                                <FormikControl
                                    control="input"
                                    label={needsKey(formik.values.type, formik.values.url) ? "API key" : provider?.keyEnd ? `API key (empty: the one saved, ••••${provider.keyEnd})` : "API key (optional)"}
                                    name="key"
                                    type="password"
                                    autocomplete="off"
                                />
                                <Hint>The key is kept encrypted and never goes to the browser. Which models each organization may use is chosen in the form of the organization.</Hint>
                            </ControlsContainer>
                            <FormButtons onCancel={cancel(onCancel)} isValid={formik.isValid} isSubmitting={busy} />
                        </Form>
                    )}
                </Formik>
            </FormCard>
        </>
    );
};

const DataKeyForm: FC<FormProps & { data: IGeoProviderKey }> = ({ account, data, onDone, onCancel }) => {
    const { send } = useAdminApi();
    const [busy, setBusy] = useState(false);
    const help = GEO_PROVIDER_HELP[data.provider];
    const save = async ({ key }: { key: string }) => {
        setBusy(true);
        const answer = await send("put", `account/${account.id}/geo_provider_key/${data.provider}`, { key: key.trim() });
        setBusy(false);
        if (answer.problem) return void toast.error(answer.problem);
        toast.success("Key saved");
        onDone();
    };
    return (
        <>
            <FormTitle isSubmitting={busy}>Key of {data.label}</FormTitle>
            <FormCard>
                <Formik initialValues={{ key: "" }} validationSchema={Yup.object().shape({ key: Yup.string().trim().required("Required") })} onSubmit={save}>
                    {(formik) => (
                        <Form>
                            <ControlsContainer>
                                <FormikControl control="input" label={data.set ? "New key" : "Key"} name="key" type="password" autocomplete="off" autoFocus />
                                {help && (
                                    <Hint>
                                        {help.use}.{" "}
                                        <a href={help.url} target="_blank" rel="noreferrer noopener">
                                            Get a key
                                        </a>
                                    </Hint>
                                )}
                            </ControlsContainer>
                            <FormButtons onCancel={cancel(onCancel)} isValid={formik.isValid} isSubmitting={busy} />
                        </Form>
                    )}
                </Formik>
            </FormCard>
        </>
    );
};

type Item = { kind: "llm"; llm: ILlmProvider } | { kind: "data"; data: IGeoProviderKey };
const nameOf = (item: Item) => (item.kind === "llm" ? item.llm.name : item.data.label);
const kindOrder = (item: Item) => (item.kind === "llm" ? 0 : 1);
const SORTS: CardSort<Item>[] = [
    // (the LLM ones in the order in which they were made: with a model in two of them, the oldest is asked)
    { label: "LLM first", compare: (a, b) => kindOrder(a) - kindOrder(b) },
    { label: "Name", compare: byText(nameOf) },
];
const FILTERS = [
    {
        all: "LLM and data",
        label: "Kind",
        options: [
            { value: "llm", label: "LLM" },
            { value: "data", label: "Data" },
        ],
        matches: (item: Item, value: string) => item.kind === value,
    },
];

const ProvidersContainer: FC<{ accounts: IAccount[] }> = ({ accounts }) => {
    const { send } = useAdminApi();
    const [chosen, setChosen] = usePersistentState<Id | null>(ACCOUNT_CHOSEN, null);
    // (the main account too: its organization may use LLM)
    const account = accounts.find((a) => a.id === chosen) ?? accounts.find((a) => !a.isMain) ?? accounts[0];
    const accountId = account?.id;
    const [loaded, setLoaded] = useState<{ accountId: Id; items: Item[] } | null>(null);
    const [open, setOpen] = useState<Item | "new" | null>(null);
    const [version, setVersion] = useState(0);
    const refresh = useCallback(() => setVersion((n) => n + 1), []);

    useEffect(() => {
        if (accountId === undefined) return;
        let mounted = true;
        void Promise.all([send<ILlmProvider[]>("get", `account/${accountId}/llm_providers`), send<IGeoProviderKey[]>("get", `account/${accountId}/geo_provider_keys`)]).then(([llm, data]) => {
            if (!mounted) return;
            const problem = llm.problem ?? data.problem;
            if (problem) toast.error(problem);
            setLoaded({
                accountId,
                items: [...(llm.data ?? []).map((p): Item => ({ kind: "llm", llm: p })), ...(data.data ?? []).map((p): Item => ({ kind: "data", data: p }))],
            });
        });
        return () => {
            mounted = false;
        };
    }, [send, accountId, version]);

    const card = useCallback(
        (item: Item): CardView => {
            if (item.kind === "llm") {
                const p = item.llm;
                return {
                    title: p.name,
                    subtitle: typeLabel(p.type),
                    icon: <BrainCircuit size={20} />,
                    color: CARD_COLORS.violet,
                    tags: [{ label: "LLM", color: CARD_COLORS.violet }],
                    lines: [
                        { icon: <LinkIcon size={14} />, text: p.url },
                        { icon: <KeyRound size={14} />, text: keyText(p.keyEnd) },
                        { icon: <Landmark size={14} />, text: usedBy(p.organizations) },
                    ],
                    details: [
                        { label: "Changed by", value: p.updatedBy },
                        { label: "On", value: new Date(p.updated).toLocaleString() },
                    ],
                    actions: (
                        <>
                            <CardButton type="button" onClick={() => setOpen(item)}>
                                <Pencil size={14} /> Edit
                            </CardButton>
                            <ConfirmDelete
                                path={`account/${accountId}/llm_provider/${p.id}`}
                                title="DELETE LLM PROVIDER"
                                question={`Are you sure to delete the provider ${p.name}?`}
                                consequences={p.organizations.length ? `Its models are taken away from ${p.organizations.join(", ")}: the nodes that use them stop working.` : "No organization uses it."}
                                onDone={refresh}
                            >
                                <Trash2 size={14} /> Delete
                            </ConfirmDelete>
                        </>
                    ),
                };
            }
            const k = item.data;
            return {
                title: k.label,
                subtitle: GEO_PROVIDER_HELP[k.provider]?.use,
                icon: <CloudSun size={20} />,
                color: CARD_COLORS.teal,
                tags: [{ label: "Data", color: CARD_COLORS.teal }],
                lines: [
                    { icon: <KeyRound size={14} />, text: keyText(k.set ? k.keyEnd : undefined) },
                    { icon: <Landmark size={14} />, text: usedBy(k.organizations) },
                ],
                details: k.updatedAt
                    ? [
                          { label: "Changed by", value: k.updatedBy ?? "" },
                          { label: "On", value: new Date(k.updatedAt).toLocaleString() },
                      ]
                    : undefined,
                actions: (
                    <>
                        <CardButton type="button" onClick={() => setOpen(item)}>
                            <Pencil size={14} /> {k.set ? "Change key" : "Set key"}
                        </CardButton>
                        {k.set && (
                            <ConfirmDelete
                                path={`account/${accountId}/geo_provider_key/${k.provider}`}
                                title="DELETE KEY"
                                question={`Are you sure to delete the key of ${k.label}?`}
                                consequences="The pipelines that use it stop getting data with it."
                                onDone={refresh}
                            >
                                <Trash2 size={14} /> Delete key
                            </ConfirmDelete>
                        )}
                    </>
                ),
            };
        },
        [accountId, refresh],
    );

    const names = useMemo(() => (accounts.length > 1 ? accounts : []), [accounts]);

    if (!account) return <Hint>You do not administer any account.</Hint>;
    if (open) {
        const form = {
            account,
            onCancel: () => setOpen(null),
            onDone: () => {
                setOpen(null);
                refresh();
            },
        };
        if (open !== "new" && open.kind === "data") return <DataKeyForm {...form} data={open.data} />;
        return <LlmProviderForm {...form} provider={open === "new" ? undefined : open.llm} />;
    }
    if (loaded?.accountId !== accountId) return <Loader />;
    return (
        <CardList
            title={`Providers of ${account.name}`}
            hint="The account pays them. What each organization may use is chosen in its form (Organizations)."
            items={loaded.items}
            keyOf={(item) => (item.kind === "llm" ? item.llm.id : item.data.provider)}
            card={card}
            sorts={SORTS}
            filters={FILTERS}
            itemName="LLM provider"
            reload={refresh}
            onCreate={() => setOpen("new")}
            extraButtons={
                names.length > 0 && (
                    <select aria-label="Account" value={accountId} onChange={(e) => setChosen(e.target.value)}>
                        {names.map((a) => (
                            <option key={a.id} value={a.id}>
                                {a.name}
                            </option>
                        ))}
                    </select>
                )
            }
        />
    );
};

export default ProvidersContainer;
