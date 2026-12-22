// "Data providers" section of the organization admin: the keys of the providers of weather and map data that the
// pipelines of the organization use (docs/mapas.md §5 and §10.3; admin_api geoProviderKey). A key is written once:
// admin_api keeps it encrypted and shows only its last 4 characters.
import { FC, useCallback, useEffect, useState } from "react";
import { AxiosError, AxiosResponse } from "axios";
import { toast } from "react-toastify";
import { RefreshCw } from "lucide-react";

import { useAuthDispatch, useAuthState } from "../../../contexts/authContext";
import { axiosAuth, getDomainName, getProtocol } from "../../../tools/tools";
import { getAxiosInstance } from "../../../tools/axiosIntance";
import axiosErrorHandler from "../../../tools/axiosErrorHandler";
import { usePersistentState } from "../../../state";
import { IOrgManaged } from "../TableColumns/organizationsManagedColumns";
import { Card, Empty, Field, IconButton, Note, Page, PrimaryButton, Select, Table, TableWrap, Toolbar } from "./LlmUsageContainer";

export interface GeoProviderKeyInfo {
    provider: string;
    label: string;
    set: boolean;
    keyEnd?: string;
    updatedBy?: string;
    updatedAt?: string;
}

// what each key is for, and where it is asked for
export const GEO_PROVIDER_HELP: Record<string, { use: string; url: string }> = {
    aemet: { use: "Observation of the stations and warnings of Spain (Weather node)", url: "https://opendata.aemet.es/centrodedescargas/altaUsuario" },
    openmeteo: { use: "Open-Meteo for commercial use (without a key, only non-commercial use)", url: "https://open-meteo.com/en/pricing" },
    meteofrance: { use: "AROME of Météo-France", url: "https://portail-api.meteofrance.fr" },
    cds: { use: "ERA5 reanalysis of the Copernicus Climate Data Store", url: "https://cds.climate.copernicus.eu" },
};

interface Props {
    orgsManaged: IOrgManaged[];
}

const GeoProviderKeysContainer: FC<Props> = ({ orgsManaged }) => {
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();
    const [orgId, setOrgId] = usePersistentState<number | null>("org.geoKeys.orgId", null);
    const [keys, setKeys] = useState<GeoProviderKeyInfo[] | null>(null);
    const [typed, setTyped] = useState<Record<string, string>>({});
    const [busy, setBusy] = useState<string | null>(null);
    const selectedOrg = orgsManaged.find((o) => o.id === orgId) ?? orgsManaged[0];
    const selectedOrgId = selectedOrg?.id;
    const baseUrl = `${getProtocol()}://${getDomainName()}/admin_api`;

    const load = useCallback(() => {
        if (!selectedOrgId) return;
        getAxiosInstance(refreshToken, authDispatch)
            .get(`${baseUrl}/geo_provider_keys/${selectedOrgId}`, axiosAuth(accessToken))
            .then((response: AxiosResponse<GeoProviderKeyInfo[]>) => setKeys(response.data))
            .catch((error: AxiosError) => {
                setKeys(null);
                axiosErrorHandler(error, authDispatch);
            });
    }, [selectedOrgId, baseUrl, accessToken, refreshToken, authDispatch]);

    useEffect(() => {
        load();
    }, [load]);

    const save = (provider: string) => {
        const key = (typed[provider] ?? "").trim();
        if (!selectedOrgId || !key) return;
        setBusy(provider);
        getAxiosInstance(refreshToken, authDispatch)
            .put(`${baseUrl}/geo_provider_key/${selectedOrgId}/${provider}`, { key }, axiosAuth(accessToken))
            .then(() => {
                toast.success("Key saved");
                setTyped((t) => ({ ...t, [provider]: "" }));
                load();
            })
            .catch((error: AxiosError) => axiosErrorHandler(error, authDispatch))
            .finally(() => setBusy(null));
    };

    const remove = (provider: string) => {
        if (!selectedOrgId || !window.confirm("Remove this key? The pipelines that use it will stop getting data from the provider.")) return;
        setBusy(provider);
        getAxiosInstance(refreshToken, authDispatch)
            .delete(`${baseUrl}/geo_provider_key/${selectedOrgId}/${provider}`, axiosAuth(accessToken))
            .then(() => {
                toast.success("Key removed");
                load();
            })
            .catch((error: AxiosError) => axiosErrorHandler(error, authDispatch))
            .finally(() => setBusy(null));
    };

    return (
        <Page>
            <Toolbar>
                <h1>Data providers</h1>
                {orgsManaged.length > 1 && (
                    <Select aria-label="Organization" value={selectedOrgId ?? ""} onChange={(e) => setOrgId(Number(e.target.value))}>
                        {orgsManaged.map((o) => (
                            <option key={o.id} value={o.id}>
                                {o.name}
                            </option>
                        ))}
                    </Select>
                )}
                <IconButton type="button" aria-label="Refresh" title="Refresh" onClick={load}>
                    <RefreshCw aria-hidden="true" />
                </IconButton>
            </Toolbar>
            {!selectedOrg && <Empty>You do not manage any organization.</Empty>}
            {keys && (
                <Card aria-labelledby="geo-keys-title">
                    <h2 id="geo-keys-title">Keys of the weather and map providers</h2>
                    <Note>
                        The pipelines of the organization use them to download data (the Weather node); the browsers never see them. A key is kept
                        encrypted: only its last 4 characters are shown.
                    </Note>
                    <TableWrap>
                        <Table>
                            <thead>
                                <tr>
                                    <th>Provider</th>
                                    <th>Key</th>
                                    <th>New key</th>
                                    <th />
                                </tr>
                            </thead>
                            <tbody>
                                {keys.map((k) => {
                                    const help = GEO_PROVIDER_HELP[k.provider];
                                    return (
                                        <tr key={k.provider}>
                                            <td>
                                                <div>{k.label}</div>
                                                {help && (
                                                    <small>
                                                        {help.use} ·{" "}
                                                        <a href={help.url} target="_blank" rel="noreferrer noopener">
                                                            get a key
                                                        </a>
                                                    </small>
                                                )}
                                            </td>
                                            <td>
                                                {k.set ? (
                                                    <span title={k.updatedAt ? `Set by ${k.updatedBy || "?"} on ${new Date(k.updatedAt).toLocaleString()}` : undefined}>
                                                        ••••{k.keyEnd}
                                                    </span>
                                                ) : (
                                                    "Not set"
                                                )}
                                            </td>
                                            <td>
                                                <Field>
                                                    <input
                                                        aria-label={`New key of ${k.label}`}
                                                        type="password"
                                                        autoComplete="off"
                                                        value={typed[k.provider] ?? ""}
                                                        onChange={(e) => setTyped((t) => ({ ...t, [k.provider]: e.target.value }))}
                                                    />
                                                </Field>
                                            </td>
                                            <td style={{ whiteSpace: "nowrap" }}>
                                                <PrimaryButton
                                                    type="button"
                                                    disabled={busy !== null || !(typed[k.provider] ?? "").trim()}
                                                    onClick={() => save(k.provider)}
                                                >
                                                    {k.set ? "Replace" : "Save"}
                                                </PrimaryButton>{" "}
                                                {k.set && (
                                                    <PrimaryButton type="button" disabled={busy !== null} onClick={() => remove(k.provider)}>
                                                        Remove
                                                    </PrimaryButton>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </Table>
                    </TableWrap>
                </Card>
            )}
        </Page>
    );
};

export default GeoProviderKeysContainer;
