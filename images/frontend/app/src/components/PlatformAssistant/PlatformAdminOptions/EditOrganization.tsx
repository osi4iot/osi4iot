import OrgSitesField, { OrgSitesValue, sameSites } from "./OrgSitesField";
import { useAdminApi } from "../Utils/useAdminApi";
import { FC, SyntheticEvent, useEffect, useState } from "react";
import { reloadTable, useIsPlatformAdmin } from "../../../state";
import styled from "styled-components";
import { Formik, Form } from "formik";
import * as Yup from "yup";
import { useAuthState, useAuthDispatch } from "../../../contexts/authContext";
import { axiosAuth, getDomainName, getProtocol } from "../../../tools/tools";
import { toast } from "react-toastify";
import FormikControl from "../../Tools/FormikControl";
import FormButtonsProps from "../../Tools/FormButtons";
import DetailsSection from "../Utils/DetailsSection";
import { addressText } from "../Utils/cardModel";
import FormTitle from "../../Tools/FormTitle";
import {
    useOrgsDispatch,
    useOrgRowIndexToEdit,
    setOrgsOptionToShow,
    useOrgIdToEdit,
} from "../../../contexts/orgsOptions";
import { ORGS_OPTIONS } from "../Utils/platformAssistantOptions";
import { getAxiosInstance } from "../../../tools/axiosIntance";
import axiosErrorHandler from "../../../tools/axiosErrorHandler";
import { AxiosResponse, AxiosError } from "axios";
import { IOrganization } from "../TableColumns/organizationsColumns";
import {
    LLM_PROVIDER_DEFAULT_URLS,
    LLM_PROVIDER_TYPE_OPTIONS,
    formatAllowedModels,
    isDefaultLlmProviderUrl,
    parseAllowedModels,
} from "../Utils/llmProviders";
import LlmAllowedModelsPicker from "./LlmAllowedModelsPicker";
import { FormCard as FormContainer, ControlsContainer, FormSection } from "../../Tools/FormTools";

const natsAccessControlOptions = [
    {
        label: "Subscribe & Publish",
        value: "Pub & Sub",
    },
    {
        label: "Subscribe",
        value: "Sub",
    },
    {
        label: "Publish",
        value: "Pub",
    },
    {
        label: "None",
        value: "None",
    },
];

const DataContainer = styled.div`
    border: 2px solid #2c3235;
    border-radius: 10px;
    padding: 10px;
    width: 100%;
    margin-bottom: 15px;
`;

const enableDisableOptions = [
    {
        label: "Enabled",
        value: true,
    },
    {
        label: "Disabled",
        value: false,
    },
];

const domainName = getDomainName();
const protocol = getProtocol();

interface EditOrganizationProps {
    organizations: IOrganization[];
    refreshOrgs: () => void;
    backToTable: () => void;
}

const roleOptions = [
    { label: "Generic", value: "Generic" },
    { label: "Provider", value: "Provider" },
];

const EditOrganization: FC<EditOrganizationProps> = ({ organizations, refreshOrgs, backToTable }) => {
    // (the GPU is given by the administrator of the platform)
    const isPlatformAdmin = useIsPlatformAdmin();
    const [isSubmitting, setIsSubmitting] = useState(false);
    const orgsDispatch = useOrgsDispatch();
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();
    const orgRowIndex = useOrgRowIndexToEdit();
    const orgId = useOrgIdToEdit();
    const [llmEnabled, setLlmEnabled] = useState(organizations[orgRowIndex].llmEnabled);
    const [changeLlmProviderApiKey, setChangeLlmProviderApiKey] = useState(false);
    const [telegramEnabled, setTelegramEnabled] = useState(organizations[orgRowIndex].telegramEnabled);
    const [changeTelegramSettings, setChangeTelegramSettings] = useState(false);
    // its sites, saved before the rest of the form (null: they could not be read, and are left as they are)
    const { send } = useAdminApi();
    const [savedSites, setSavedSites] = useState<OrgSitesValue | null>(null);
    const [sites, setSites] = useState<OrgSitesValue | null>(null);
    const [sitesProblem, setSitesProblem] = useState<string | null>(null);
    const [sitesConfirmed, setSitesConfirmed] = useState(false);
    // (the main organization of the platform has none)
    const isMain = organizations[orgRowIndex].role === "Main";
    useEffect(() => {
        if (isMain) return;
        let mounted = true;
        void send<OrgSitesValue>("get", `organization_buildings/${orgId}`).then((answer) => {
            if (!mounted) return;
            if (answer.problem) toast.error(answer.problem);
            setSavedSites(answer.data ?? null);
            setSites(answer.data ?? null);
        });
        return () => {
            mounted = false;
        };
    }, [send, orgId, isMain]);
    const changeTelegramSettingsOptions = [
        { label: "Yes", value: true },
        { label: "No", value: false },
    ];
    const changeLlmProviderApiKeyOptions = [
        { label: "Yes", value: true },
        { label: "No", value: false },
    ];

    const initialOrgData = {
        name: organizations[orgRowIndex].name,
        acronym: organizations[orgRowIndex].acronym,
        buildingId: organizations[orgRowIndex].buildingId,
        role: organizations[orgRowIndex].role,
        natsAccessControl: organizations[orgRowIndex].natsAccessControl,
        llmEnabled: organizations[orgRowIndex].llmEnabled,
        llmProviderUrl: organizations[orgRowIndex].llmProviderUrl || "https://api.openai.com/v1",
        llmProviderType: organizations[orgRowIndex].llmProviderType || "openai",
        llmAllowedModelsText: formatAllowedModels(organizations[orgRowIndex].llmAllowedModels),
        changeLlmProviderApiKey: false,
        llmProviderApiKey: "",
        gpuUsageEnabled: organizations[orgRowIndex].gpuUsageEnabled || false,
        ragEnabled: organizations[orgRowIndex].ragEnabled || false,
        telegramEnabled: organizations[orgRowIndex].telegramEnabled || false,
        changeTelegramSettings: false,
        telegramBotToken: "",
    };

    const validationSchema = Yup.object().shape({
        name: Yup.string().max(190, "The maximum number of characters allowed is 190").required("Required"),
        acronym: Yup.string().max(20, "The maximum number of characters allowed is 20").required("Required"),

        llmProviderUrl: Yup.string().when("llmEnabled", {
            is: true,
            then: (schema) => schema.url("Enter a valid url").required("Required"),
            otherwise: (schema) => schema.notRequired(),
        }),

        llmProviderApiKey: Yup.string().when(["llmEnabled", "changeLlmProviderApiKey"], {
            is: (llmEnabled: boolean, changeLlmProviderApiKey: boolean) => llmEnabled && changeLlmProviderApiKey,
            then: (schema) => schema.required("Required"),
            otherwise: (schema) => schema.notRequired(),
        }),

        telegramBotToken: Yup.string().when(["telegramEnabled", "changeTelegramSettings"], {
            is: (telegramEnabled: boolean, changeTelegramSettings: boolean) =>
                telegramEnabled && changeTelegramSettings,
            then: (schema) => schema.required("Required"),
            otherwise: (schema) => schema.notRequired(),
        }),
    });

    const onSubmit = async (values: {}, actions: any) => {
        const llmEnabled = (values as any).llmEnabled as boolean;
        const changeLlmProviderApiKey = (values as any).changeLlmProviderApiKey as boolean;
        const llmProviderApiKey = (values as any).llmProviderApiKey as string;
        if (llmEnabled && changeLlmProviderApiKey) {
            if (llmProviderApiKey === "-") {
                toast.error("Please provide a valid LLM provider api key");
                setIsSubmitting(false);
                return;
            }
        }

        const telegramEnabled = (values as any).telegramEnabled as boolean;
        const changeTelegramSettings = (values as any).changeTelegramSettings as boolean;
        const telegramBotToken = (values as any).telegramBotToken as string;
        if (telegramEnabled && changeTelegramSettings) {
            if (telegramBotToken === "-") {
                toast.error("Please provide a valid Telegram bot token");
                setIsSubmitting(false);
                return;
            }
        }

        if (sites && savedSites && !sameSites(sites, savedSites)) {
            const answer = await send("put", `organization_buildings/${orgId}`, { ...sites, confirm: sitesConfirmed });
            if (answer.problem) {
                if (answer.status === 409) setSitesProblem(answer.problem);
                else toast.error(answer.problem);
                actions.setSubmitting(false);
                return;
            }
            setSavedSites(sites);
            reloadTable("buildings");
            reloadTable("floors");
            reloadTable("spaces");
        }

        const url = `${protocol}://${domainName}/admin_api/organization/id/${orgId}`;
        const config = axiosAuth(accessToken);

        if (sites) (values as any).buildingId = sites.mainBuildingId;

        // The allowed models are edited as text, one id per line.
        const { llmAllowedModelsText, ...orgData } = values as any;
        orgData.llmAllowedModels = parseAllowedModels(llmAllowedModelsText);

        setIsSubmitting(true);
        getAxiosInstance(refreshToken, authDispatch)
            .patch(url, orgData, config)
            .then((response: AxiosResponse<any, any>) => {
                const data = response.data;
                toast.success(data.message);
                const orgsOptionToShow = { orgsOptionToShow: ORGS_OPTIONS.TABLE };
                setIsSubmitting(false);
                setOrgsOptionToShow(orgsDispatch, orgsOptionToShow);
            })
            .catch((error: AxiosError) => {
                axiosErrorHandler(error, authDispatch);
                backToTable();
            })
            .finally(() => {
                refreshOrgs();
                reloadTable("orgsManaged");
                reloadTable("orgsMembership");
                reloadTable("groups");
                reloadTable("groupsMembership");
                reloadTable("orgsOfGroupsManaged");
            });
    };

    const onCancel = (e: SyntheticEvent) => {
        e.preventDefault();
        backToTable();
    };

    // A new provider type brings its usual URL, unless one was typed.
    const onLlmProviderTypeChange = (e: { value: string }, formik: any) => {
        formik.setFieldValue("llmProviderType", e.value);
        if (isDefaultLlmProviderUrl(formik.values.llmProviderUrl)) {
            formik.setFieldValue("llmProviderUrl", LLM_PROVIDER_DEFAULT_URLS[e.value] || "");
        }
    };

    const onEnableLLMChange = (e: { value: boolean }, formik: any) => {
        setLlmEnabled(e.value);
        formik.setFieldValue("llmEnabled", e.value);
    };

    const onEnableGpuUsageChange = (e: { value: boolean }, formik: any) => {
        formik.setFieldValue("gpuUsageEnabled", e.value);
    };

    const onEnableTelegramChange = (e: { value: boolean }, formik: any) => {
        setTelegramEnabled(e.value);
        formik.setFieldValue("telegramEnabled", e.value);
        if (e.value === true) {
            setChangeTelegramSettings(true);
            formik.setFieldValue("changeTelegramSettings", true);
            formik.setFieldValue("telegramBotToken", "");
        }
    };

    const onChangeTelegramSettingsChange = (e: { value: boolean }, formik: any) => {
        setChangeTelegramSettings(e.value);
        formik.setFieldValue("changeTelegramSettings", e.value);
    };

    const onChangeLlmProviderApiKeyChange = (e: { value: boolean }, formik: any) => {
        setChangeLlmProviderApiKey(e.value);
        formik.setFieldValue("changeLlmProviderApiKey", e.value);
    };

    return (
        <>
            <FormTitle isSubmitting={isSubmitting}>Edit org</FormTitle>
            <FormContainer>
                <Formik initialValues={initialOrgData} validationSchema={validationSchema} onSubmit={onSubmit}>
                    {(formik) => (
                        // @ts-ignore
                        <Form>
                            <ControlsContainer>
                                <FormikControl control="input" label="Org name" name="name" type="text" />
                                <FormikControl control="input" label="Org acronym" name="acronym" type="text" />
                                <FormikControl
                                    control="input"
                                    label="Role"
                                    name="role"
                                    type="select"
                                    options={roleOptions}
                                />
                                {sites && (
                                    <FormSection title="Sites">
                                        <OrgSitesField
                                            value={sites}
                                            accountId={organizations[orgRowIndex].accountId}
                                            onChange={(value) => {
                                                setSites(value);
                                                setSitesProblem(null);
                                                setSitesConfirmed(false);
                                            }}
                                            problem={sitesProblem}
                                            confirmed={sitesConfirmed}
                                            onConfirm={setSitesConfirmed}
                                        />
                                    </FormSection>
                                )}
                                <FormikControl
                                    control="select"
                                    label="NATS access control"
                                    name="natsAccessControl"
                                    options={natsAccessControlOptions}
                                    type="text"
                                />
                                {isPlatformAdmin && (
                                    <FormikControl
                                        control="select"
                                        label="Enable GPU usage"
                                        name="gpuUsageEnabled"
                                        options={enableDisableOptions}
                                        type="text"
                                        onChange={(e) => onEnableGpuUsageChange(e, formik)}
                                    />
                                )}
                                <FormikControl
                                    control="select"
                                    label="Enable knowledge base (RAG)"
                                    name="ragEnabled"
                                    options={enableDisableOptions}
                                    type="text"
                                    onChange={(e) => formik.setFieldValue("ragEnabled", e.value)}
                                />
                                <FormSection title="Telegram bot">
                                <DataContainer>
                                    <FormikControl
                                        control="select"
                                        label="Enable Telegram"
                                        name="telegramEnabled"
                                        options={enableDisableOptions}
                                        type="text"
                                        onChange={(e) => onEnableTelegramChange(e, formik)}
                                    />
                                    {telegramEnabled && (
                                        <FormikControl
                                            control="select"
                                            label="Change settings"
                                            name="changeTelegramSettings"
                                            options={changeTelegramSettingsOptions}
                                            type="text"
                                            onChange={(e) => onChangeTelegramSettingsChange(e, formik)}
                                        />
                                    )}
                                    {telegramEnabled && changeTelegramSettings && (
                                        <FormikControl
                                            control="input"
                                            label="Telegram bot token"
                                            name="telegramBotToken"
                                            type="password"
                                            autocomplete="off"
                                        />
                                    )}
                                </DataContainer>
                                </FormSection>
                                <FormSection title="Large language model (LLM)">
                                <DataContainer>
                                    <FormikControl
                                        control="select"
                                        label="Enable LLM"
                                        name="llmEnabled"
                                        options={enableDisableOptions}
                                        type="text"
                                        onChange={(e) => onEnableLLMChange(e, formik)}
                                    />
                                    {llmEnabled && (
                                        <>
                                            <FormikControl
                                                control="select"
                                                label="LLM provider type"
                                                name="llmProviderType"
                                                options={LLM_PROVIDER_TYPE_OPTIONS}
                                                type="text"
                                                onChange={(e) => onLlmProviderTypeChange(e, formik)}
                                            />
                                            <FormikControl
                                                control="input"
                                                label="LLM provider url"
                                                name="llmProviderUrl"
                                                type="text"
                                            />
                                            <FormikControl
                                                control="select"
                                                label="Change LLM provider api key"
                                                name="changeLlmProviderApiKey"
                                                options={changeLlmProviderApiKeyOptions}
                                                type="text"
                                                onChange={(e) => onChangeLlmProviderApiKeyChange(e, formik)}
                                            />
                                            {changeLlmProviderApiKey && (
                                                <FormikControl
                                                    control="input"
                                                    label="LLM provider api key"
                                                    name="llmProviderApiKey"
                                                    type="password"
                                                    autocomplete="off"
                                                />
                                            )}
                                            <FormikControl
                                                control="textarea"
                                                label="Allowed models (one id per line; empty: all the provider offers)"
                                                name="llmAllowedModelsText"
                                                type="text"
                                            />
                                            <LlmAllowedModelsPicker
                                                orgId={orgId}
                                                providerType={formik.values.llmProviderType}
                                                providerUrl={formik.values.llmProviderUrl}
                                                apiKey={changeLlmProviderApiKey ? formik.values.llmProviderApiKey : ""}
                                                value={formik.values.llmAllowedModelsText}
                                                onChange={(text) => formik.setFieldValue("llmAllowedModelsText", text)}
                                            />
                                        </>
                                    )}
                                </DataContainer>
                                </FormSection>
                                <DetailsSection
                                    details={[
                                        { label: "Id", value: orgId },
                                        { label: "Org hash", value: organizations[orgRowIndex].orgHash, copy: true },
                                        { label: "Address", value: addressText(organizations[orgRowIndex]) },
                                    ]}
                                />
                            </ControlsContainer>
                            <FormButtonsProps
                                onCancel={onCancel}
                                isValid={formik.isValid}
                                isSubmitting={formik.isSubmitting}
                            />
                        </Form>
                    )}
                </Formik>
            </FormContainer>
        </>
    );
};

export default EditOrganization;
