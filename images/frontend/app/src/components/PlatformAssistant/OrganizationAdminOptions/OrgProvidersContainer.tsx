// Organization admin → Models and data: what the organization may use of the LLM and data providers of its account, which
// pays them (docs/arquitectura_cuentas.md §15). It is only seen here: the administrator of the account decides it.
import { FC, useCallback, useEffect, useState } from "react";
import { toast } from "react-toastify";
import { RefreshCw } from "lucide-react";
import { usePersistentState } from "../../../state";
import { IOrgManaged } from "../TableColumns/organizationsManagedColumns";
import { GEO_PROVIDER_HELP } from "../Utils/llmProviders";
import { useAdminApi } from "../Utils/useAdminApi";
import { Card, Empty, IconButton, Note, Page, Select, Table, TableWrap, Toolbar } from "./LlmUsageContainer";

export interface OrgProviders {
    llmEnabled: boolean;
    models: { provider: string; type: string; model: string; use: "chat" | "transcription" | "speech" }[];
    monthlyTokenLimit: number; // 0: no limit
    warningPercent: number;
    dataProviders: { provider: string; label: string; granted: boolean; set: boolean }[];
}

const USES = { chat: "Agents and translations", transcription: "Transcribes voice", speech: "Speaks" };

const dataState = ({ provider, granted, set }: OrgProviders["dataProviders"][number]): string => {
    if (granted && set) return "Available";
    if (provider === "openmeteo") return "Only its free service, for non-commercial use";
    return granted ? "The account has no key of it yet" : "Not available";
};

const OrgProvidersContainer: FC<{ orgsManaged: IOrgManaged[] }> = ({ orgsManaged }) => {
    const { send } = useAdminApi();
    const [orgId, setOrgId] = usePersistentState<Id | null>("org.providers.orgId", null);
    const org = orgsManaged.find((o) => o.id === orgId) ?? orgsManaged[0];
    const selected = org?.id;
    const [loaded, setLoaded] = useState<{ orgId: Id; data: OrgProviders } | null>(null);
    const [version, setVersion] = useState(0);
    const refresh = useCallback(() => setVersion((n) => n + 1), []);

    useEffect(() => {
        if (selected === undefined) return;
        let mounted = true;
        void send<OrgProviders>("get", `organization_providers/${selected}`).then((answer) => {
            if (!mounted) return;
            if (answer.problem) toast.error(answer.problem);
            if (answer.data) setLoaded({ orgId: selected, data: answer.data });
        });
        return () => {
            mounted = false;
        };
    }, [send, selected, version]);

    const data = loaded && loaded.orgId === selected ? loaded.data : null;
    return (
        <Page>
            <Toolbar>
                <h1>Models and data</h1>
                {orgsManaged.length > 1 && (
                    <Select aria-label="Organization" value={selected ?? ""} onChange={(e) => setOrgId(e.target.value)}>
                        {orgsManaged.map((o) => (
                            <option key={o.id} value={o.id}>
                                {o.name}
                            </option>
                        ))}
                    </Select>
                )}
                <IconButton type="button" aria-label="Refresh" title="Refresh" onClick={refresh}>
                    <RefreshCw aria-hidden="true" />
                </IconButton>
            </Toolbar>
            {!org && <Empty>You do not manage any organization.</Empty>}
            {data && (
                <>
                    <Note style={{ marginTop: 0 }}>
                        The account of the organization pays these providers: its administrator chooses what the organization may use. Which of its groups use LLM, and their monthly
                        limits, is decided in Groups and in AI usage.
                    </Note>
                    <Card aria-labelledby="org-models-title">
                        <h2 id="org-models-title">LLM models</h2>
                        {!data.llmEnabled ? (
                            <Empty>The organization does not have LLM.</Empty>
                        ) : data.models.length === 0 ? (
                            <Empty>The organization has no models yet.</Empty>
                        ) : (
                            <TableWrap>
                                <Table>
                                    <thead>
                                        <tr>
                                            <th scope="col">Model</th>
                                            <th scope="col">Provider</th>
                                            <th scope="col">Use</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {data.models.map((m) => (
                                            <tr key={`${m.provider}|${m.model}`}>
                                                <td>{m.model}</td>
                                                <td>{m.provider}</td>
                                                <td>{USES[m.use]}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </Table>
                            </TableWrap>
                        )}
                        {data.llmEnabled && (
                            <Note>
                                {data.monthlyTokenLimit > 0
                                    ? `Monthly limit: ${data.monthlyTokenLimit.toLocaleString("en")} tokens; its users are warned at ${data.warningPercent} %, and at the limit the AI tools stop until the month ends.`
                                    : "Without a monthly token limit."}
                            </Note>
                        )}
                    </Card>
                    <Card aria-labelledby="org-data-title">
                        <h2 id="org-data-title">Weather and map data</h2>
                        <TableWrap>
                            <Table>
                                <thead>
                                    <tr>
                                        <th scope="col">Provider</th>
                                        <th scope="col">Its key</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {data.dataProviders.map((p) => (
                                        <tr key={p.provider}>
                                            <td>
                                                <div>{p.label}</div>
                                                <small>{GEO_PROVIDER_HELP[p.provider]?.use}</small>
                                            </td>
                                            <td>{dataState(p)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </Table>
                        </TableWrap>
                    </Card>
                </>
            )}
        </Page>
    );
};

export default OrgProvidersContainer;
