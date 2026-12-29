import { FC, useCallback, useEffect, useMemo, useState } from "react";
import styled from "styled-components";
import { AxiosError, AxiosResponse } from "axios";
import { RefreshCw } from "lucide-react";
import { useAuthState, useAuthDispatch } from "../../../../contexts/authContext";
import { axiosAuth, getDomainName, getProtocol } from "../../../../tools/tools";
import { getAxiosInstance } from "../../../../tools/axiosIntance";
import { ILlmModelInfo, formatLlmModelLabel } from "../../Utils/llmProviders";
import { Input, Select } from "./types";

// The LLM model of an AI node, chosen from those that the account grants to the group's organization
// (docs/arquitectura_cuentas.md §15): admin_api says them and refuses a pipeline with another one.
//
// The node stores the bare id ("anthropic/claude-sonnet-4.5" on
// OpenRouter); pipelines finds its provider. Models
// stored before as "openai:gpt-4o" still work and are shown as they are.

interface GroupModels {
    llmEnabled: boolean;
    models: ILlmModelInfo[];
    error?: string;
}

const domainName = getDomainName();
const protocol = getProtocol();

const Row = styled.div`
    display: flex;
    align-items: center;
    gap: 6px;
`;

const RefreshButton = styled.button`
    display: flex;
    align-items: center;
    justify-content: center;
    background: none;
    border: 1px solid #2c3235;
    border-radius: 4px;
    color: #c9c9c9;
    padding: 4px;
    cursor: pointer;

    &:hover {
        color: white;
        border-color: #3274d9;
    }

    &:disabled {
        cursor: default;
        opacity: 0.5;
    }
`;

const Hint = styled.div`
    color: #9a9a9a;
    font-size: 11px;
    margin-top: 4px;
`;

const ErrorHint = styled(Hint)`
    color: #f2495c;
`;

const LEGACY_PREFIXES = ["openai", "anthropic", "google", "gemini", "ollama", "azure", "deepseek", "bedrock"];

// "openai:gpt-4o" (stored before) -> "gpt-4o".
const stripLegacyPrefix = (model: string): string => {
    const i = model.indexOf(":");
    return i > 0 && LEGACY_PREFIXES.includes(model.slice(0, i).toLowerCase()) ? model.slice(i + 1) : model;
};

// One list per group while the editor is open.
const listCache = new Map<Id, GroupModels>();

interface LlmModelSelectProps {
    groupId: Id;
    value: string;
    onChange: (model: string) => void;
    // the option for no model (the node's default), always shown when given
    emptyLabel?: string;
}

const LlmModelSelect: FC<LlmModelSelectProps> = ({ groupId, value, onChange, emptyLabel }) => {
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();
    const [list, setList] = useState<GroupModels | null>(listCache.get(groupId) || null);
    const [loading, setLoading] = useState(false);
    const [filter, setFilter] = useState("");

    const load = useCallback(
        (refresh: boolean) => {
            setLoading(true);
            const url = `${protocol}://${domainName}/admin_api/group_llm_models/${groupId}${refresh ? "?refresh=true" : ""}`;
            getAxiosInstance(refreshToken, authDispatch)
                .get(url, axiosAuth(accessToken))
                .then((response: AxiosResponse<GroupModels>) => {
                    listCache.set(groupId, response.data);
                    setList(response.data);
                })
                .catch((error: AxiosError) => {
                    const message = (error.response?.data as { message?: string })?.message || error.message;
                    setList({ llmEnabled: true, error: message, models: [] });
                })
                .finally(() => setLoading(false));
        },
        [accessToken, refreshToken, authDispatch, groupId],
    );

    useEffect(() => {
        if (!listCache.has(groupId)) load(false);
    }, [groupId, load]);

    // A model stored as "openai:gpt-4o" is the list's "gpt-4o", or
    // "openai/gpt-4o" on OpenRouter (pipelines does the same).
    const current = useMemo(() => {
        const ids = new Set((list?.models || []).map((m) => m.id));
        if (!value || ids.has(value)) return value;
        const stripped = stripLegacyPrefix(value);
        if (ids.has(stripped)) return stripped;
        if (value.startsWith("openai:") && ids.has(`openai/${stripped}`)) return `openai/${stripped}`;
        return value;
    }, [list, value]);

    const models: ILlmModelInfo[] = useMemo(() => {
        const all = list?.models || [];
        const f = filter.trim().toLowerCase();
        const shown = f === "" ? all : all.filter((m) => m.id.toLowerCase().includes(f) || m.name.toLowerCase().includes(f));
        // The node's model always shows, even when the list does not
        // have it (a model stored before, or one no longer allowed).
        if (current && !shown.some((m) => m.id === current)) {
            return [{ id: current, name: current, supportsTools: null }, ...shown];
        }
        return shown;
    }, [list, filter, current]);

    const valueInList = !!list && list.models.some((m) => m.id === current);

    return (
        <>
            {(list?.models.length || 0) > 15 && (
                <Input
                    type="text"
                    value={filter}
                    placeholder={`Filter ${list?.models.length} models...`}
                    onChange={(e: { target: { value: string } }) => setFilter(e.target.value)}
                    style={{ marginBottom: "4px" }}
                />
            )}
            <Row>
                <Select value={current} onChange={(e: { target: { value: string } }) => onChange(e.target.value)}>
                    {(!current || emptyLabel) && <option value="">{emptyLabel ?? "Select a model..."}</option>}
                    {models.map((m) => (
                        <option key={m.id} value={m.id}>
                            {m.id === current && list && !valueInList ? `${m.id} (not in the list)` : formatLlmModelLabel(m)}
                        </option>
                    ))}
                </Select>
                <RefreshButton type="button" title="Load the models again" onClick={() => load(true)} disabled={loading}>
                    <RefreshCw size={14} />
                </RefreshButton>
            </Row>
            {loading && !list && <Hint>Loading the models...</Hint>}
            {list?.error && <ErrorHint>The models could not be listed: {list.error}</ErrorHint>}
            {list && !list.error && !list.llmEnabled && <Hint>The organization does not have LLM: the administrator of its account enables it.</Hint>}
            {list && !list.error && list.llmEnabled && list.models.length === 0 && (
                <Hint>The organization has no models: the administrator of its account grants them.</Hint>
            )}
            {current && list && list.models.length > 0 && !valueInList && (
                <Hint>This model is not among those of the organization: choose one from the list.</Hint>
            )}
        </>
    );
};

export default LlmModelSelect;
