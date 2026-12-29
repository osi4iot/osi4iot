// What an organization may use of what its account pays (docs/arquitectura_cuentas.md §15), in its form: the models of the
// LLM providers of the account, its monthly tokens, and the keys of the data providers.
import { FC, ReactNode, useEffect, useState } from "react";
import styled from "styled-components";
import * as Yup from "yup";
import FormikControl from "../../Tools/FormikControl";
import { FormSection, scrollbarStyle } from "../../Tools/FormTools";
import { focusRing, panelColors as c } from "../DigitalTwin3DViewer/AssistantPanel/controls";
import { formatLlmModelLabel, GEO_PROVIDER_HELP, IGeoProviderKey, ILlmGrant, ILlmModelList, ILlmProvider, isVoiceModel } from "../Utils/llmProviders";
import { useAdminApi } from "../Utils/useAdminApi";

const LONG_LIST = 15;

const Box = styled.div`
    border: 2px solid #2c3235;
    border-radius: 10px;
    padding: 10px;
    width: 100%;
    box-sizing: border-box;
    margin-bottom: 15px;
    font-size: 13px;
    color: ${c.text};

    .provider {
        margin: 0 0 12px;
        padding: 8px 10px;
        border: 1px solid ${c.border};
        border-radius: 8px;
    }
    .head {
        display: flex;
        justify-content: space-between;
        gap: 8px;
        font-weight: 600;
    }
    ul {
        list-style: none;
        margin: 6px 0;
        padding: 0;
        max-height: 220px;
        overflow: auto;
        ${scrollbarStyle}
    }
    li {
        padding: 3px 0;
    }
    label {
        display: inline-flex;
        align-items: flex-start;
        gap: 8px;
        line-height: 1.35;
        cursor: pointer;
    }
    .muted {
        color: ${c.textMuted};
        font-weight: 400;
    }
    .error {
        color: ${c.danger};
    }
    p {
        margin: 4px 0;
    }
    .add {
        display: flex;
        gap: 6px;
        margin-top: 6px;
    }
    .text {
        flex: 1;
        min-width: 0;
        width: 100%;
        box-sizing: border-box;
        padding: 6px 8px;
        color: ${c.text};
        background: ${c.field};
        border: 1px solid ${c.border};
        border-radius: 6px;
        ${focusRing}
    }
    button {
        padding: 5px 12px;
        color: ${c.accentText};
        background: ${c.accentSoft};
        border: 0;
        border-radius: 6px;
        cursor: pointer;
        ${focusRing}
    }
    button:disabled {
        color: ${c.textDisabled};
        cursor: default;
    }
`;

// The answer of a request that depends on the account (undefined: it is not known yet)
const useOfAccount = <T,>(path: string | null): { data?: T; problem: string | null } => {
    const { send } = useAdminApi();
    const [answer, setAnswer] = useState<{ path: string; data?: T; problem: string | null } | null>(null);
    useEffect(() => {
        if (!path) return;
        let mounted = true;
        void send<T>("get", path).then(({ data, problem }) => {
            if (mounted) setAnswer({ path, data, problem });
        });
        return () => {
            mounted = false;
        };
    }, [send, path]);
    return answer?.path === path ? answer : { problem: null };
};

const ProviderModels: FC<{ accountId: Id; provider: ILlmProvider; granted: string[]; onChange: (models: string[]) => void }> = ({ accountId, provider, granted, onChange }) => {
    const { data, problem } = useOfAccount<ILlmModelList>(`account/${accountId}/llm_provider/${provider.id}/models`);
    const [filter, setFilter] = useState("");
    const [typed, setTyped] = useState("");
    const offered = data?.models ?? [];
    const error = problem ?? data?.error;
    // (those granted that the provider does not list are shown too: they are taken away here)
    const unlisted = granted.filter((id) => !offered.some((m) => m.id === id)).map((id) => ({ id, name: id, supportsTools: null }));
    const wanted = filter.trim().toLowerCase();
    const shown = [...unlisted, ...offered].filter((m) => !wanted || m.id.toLowerCase().includes(wanted) || (m.name ?? "").toLowerCase().includes(wanted));
    const toggle = (id: string) => onChange(granted.includes(id) ? granted.filter((g) => g !== id) : [...granted, id]);
    const add = () => {
        const id = typed.trim();
        if (id && !granted.includes(id)) onChange([...granted, id]);
        setTyped("");
    };
    return (
        <div className="provider" role="group" aria-label={provider.name}>
            <div className="head">
                <span>{provider.name}</span>
                <span className="muted">{granted.length ? `${granted.length} granted` : "None granted"}</span>
            </div>
            {!data && !problem && <p className="muted">Asking the provider for its models…</p>}
            {error && <p className="error">Its models could not be listed: {error}</p>}
            {offered.length > LONG_LIST && (
                <input className="text" type="text" aria-label={`Filter the models of ${provider.name}`} placeholder={`Filter ${offered.length} models…`} value={filter} onChange={(e) => setFilter(e.target.value)} />
            )}
            {shown.length > 0 && (
                <ul>
                    {shown.map((m) => (
                        <li key={m.id}>
                            <label>
                                <input type="checkbox" checked={granted.includes(m.id)} onChange={() => toggle(m.id)} />
                                <span>
                                    {formatLlmModelLabel(m)}
                                    {isVoiceModel(m.id) && <span className="muted"> · voice of the chat and of the speech nodes</span>}
                                </span>
                            </label>
                        </li>
                    ))}
                </ul>
            )}
            <div className="add">
                <input
                    className="text"
                    type="text"
                    aria-label={`Another model of ${provider.name}`}
                    placeholder="Another model, by its id"
                    maxLength={190}
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                    onKeyDown={(e) => {
                        // (it adds the model: it does not send the form)
                        if (e.key !== "Enter") return;
                        e.preventDefault();
                        add();
                    }}
                />
                <button type="button" disabled={!typed.trim()} onClick={add}>
                    Add
                </button>
            </div>
        </div>
    );
};

export const LlmGrantsField: FC<{ accountId: Id | null; value: ILlmGrant[]; onChange: (grants: ILlmGrant[]) => void }> = ({ accountId, value, onChange }) => {
    const { data: providers, problem } = useOfAccount<ILlmProvider[]>(accountId === null ? null : `account/${accountId}/llm_providers`);
    if (accountId === null) return <p className="muted">Choose first the account of the organization.</p>;
    if (problem) return <p className="error">{problem}</p>;
    if (!providers) return <p className="muted">Loading the providers of the account…</p>;
    if (!providers.length) return <p className="muted">The account has no LLM providers yet: they are added in Account admin → Providers.</p>;
    return (
        <>
            <p className="muted">Its nodes only use the models ticked here; without any, none.</p>
            {providers.map((p) => (
                <ProviderModels
                    key={p.id}
                    accountId={accountId}
                    provider={p}
                    granted={value.filter((g) => g.providerId === p.id).map((g) => g.model)}
                    onChange={(models) => onChange([...value.filter((g) => g.providerId !== p.id), ...models.map((model) => ({ providerId: p.id, model }))])}
                />
            ))}
        </>
    );
};

export const DataProvidersField: FC<{ accountId: Id | null; value: string[]; onChange: (providers: string[]) => void }> = ({ accountId, value, onChange }) => {
    const { data: keys, problem } = useOfAccount<IGeoProviderKey[]>(accountId === null ? null : `account/${accountId}/geo_provider_keys`);
    let content: ReactNode = <p className="muted">Loading the keys of the account…</p>;
    if (accountId === null) content = <p className="muted">Choose first the account of the organization.</p>;
    else if (problem) content = <p className="error">{problem}</p>;
    else if (keys)
        content = (
            <ul>
                {keys.map((k) => (
                    <li key={k.provider}>
                        <label>
                            <input
                                type="checkbox"
                                checked={value.includes(k.provider)}
                                onChange={() => onChange(value.includes(k.provider) ? value.filter((p) => p !== k.provider) : [...value, k.provider])}
                            />
                            <span>
                                {k.label} <span className="muted">{k.set ? GEO_PROVIDER_HELP[k.provider]?.use : "the account has no key of it yet"}</span>
                            </span>
                        </label>
                    </li>
                ))}
            </ul>
        );
    return (
        <Box>
            <p className="muted">The keys of the account that its pipelines may use. The free service of Open-Meteo needs none.</p>
            {content}
        </Box>
    );
};

// ── both, in the form ──────────────────────────────────────

export interface OrgProvidersValues {
    llmEnabled: boolean;
    llmModels: ILlmGrant[];
    // (as they are written)
    llmMonthlyTokenLimit: number | string;
    llmTokenWarningPercent: number | string;
    geoProviders: string[];
}

export const orgProvidersOf = (org?: Partial<OrgProvidersValues>): OrgProvidersValues => ({
    llmEnabled: org?.llmEnabled ?? false,
    llmModels: org?.llmModels ?? [],
    llmMonthlyTokenLimit: org?.llmMonthlyTokenLimit ?? 0,
    llmTokenWarningPercent: org?.llmTokenWarningPercent ?? 80,
    geoProviders: org?.geoProviders ?? [],
});

const whole = () => Yup.number().typeError("Enter a whole number").integer("Enter a whole number").required("Required");
export const orgProvidersSchema = {
    llmMonthlyTokenLimit: whole().min(0, "0 or more").max(1e15, "It is too big"),
    llmTokenWarningPercent: whole().min(1, "From 1 to 100").max(100, "From 1 to 100"),
};

// what is sent: the numbers as numbers
export const orgProvidersInput = (values: OrgProvidersValues) => ({
    llmMonthlyTokenLimit: Number(values.llmMonthlyTokenLimit),
    llmTokenWarningPercent: Number(values.llmTokenWarningPercent),
});

const YES_NO = [
    { label: "Enabled", value: true },
    { label: "Disabled", value: false },
];

const OrgProvidersFields: FC<{ accountId: Id | null; values: OrgProvidersValues; setValue: (name: keyof OrgProvidersValues, value: unknown) => void }> = ({ accountId, values, setValue }) => (
    <>
        <FormSection title="Large language model (LLM)">
            <Box>
                <FormikControl control="select" label="Enable LLM" name="llmEnabled" options={YES_NO} type="text" onChange={(e: { value: boolean }) => setValue("llmEnabled", e.value)} />
                {values.llmEnabled && (
                    <>
                        <LlmGrantsField accountId={accountId} value={values.llmModels} onChange={(grants) => setValue("llmModels", grants)} />
                        <FormikControl control="input" label="Monthly token limit (0: no limit; at the limit its AI tools stop)" name="llmMonthlyTokenLimit" type="text" />
                        <FormikControl control="input" label="Warn its users at (% of the limit)" name="llmTokenWarningPercent" type="text" />
                    </>
                )}
            </Box>
        </FormSection>
        <FormSection title="Data providers">
            <DataProvidersField accountId={accountId} value={values.geoProviders} onChange={(providers) => setValue("geoProviders", providers)} />
        </FormSection>
    </>
);

export default OrgProvidersFields;
