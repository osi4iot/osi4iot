import GroupPlacesField from "./GroupPlacesField";
import { GroupPlaces, samePlaces, withoutPlaces } from "./groupPlacesModel";
import { useAdminApi } from "../Utils/useAdminApi";
import { FC, useState, SyntheticEvent, useEffect } from "react";
import { reloadTable } from "../../../state";
import { Formik, Form } from "formik";
import * as Yup from "yup";
import { useAuthState, useAuthDispatch } from "../../../contexts/authContext";
import { axiosAuth, getDomainName, getProtocol } from "../../../tools/tools";
import { toast } from "react-toastify";
import FormikControl from "../../Tools/FormikControl";
import FormButtonsProps from "../../Tools/FormButtons";
import DetailsSection from "../Utils/DetailsSection";
import FormTitle from "../../Tools/FormTitle";
import {
    setGroupsOptionToShow,
    useGroupIdToEdit,
    useGroupsDispatch,
    useGroupRowIndexToEdit,
    useGroupInputData,
} from "../../../contexts/groupsOptions";
import { GROUPS_OPTIONS } from "../Utils/platformAssistantOptions";
import { IGroup } from "../TableColumns/groupsColumns";
import { IOrgManaged } from "../TableColumns/organizationsManagedColumns";
import { getAxiosInstance } from "../../../tools/axiosIntance";
import axiosErrorHandler from "../../../tools/axiosErrorHandler";
import { AxiosResponse, AxiosError } from "axios";
import { ControlsContainer, FieldContainer, StaticFormContainer, FormSection } from "../../Tools/FormTools";
import { timeZoneOptions } from "../../../tools/timeZones";

// The AI agents show times in the user's time zone (the chat sends it);
// the group's is for when it is not known (Telegram, voice notes).
const timeZoneSelectOptions = timeZoneOptions();

const folderPermissionOptions = [
    {
        label: "Viewer",
        value: "Viewer",
    },
    {
        label: "Editor",
        value: "Editor",
    },
];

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

interface EditGroupProps {
    groups: IGroup[];
    orgsManagedTable: IOrgManaged[];
    backToTable: () => void;
    refreshGroups: () => void;
}

const EditGroup: FC<EditGroupProps> = ({
    groups,
    orgsManagedTable,
    backToTable,
    refreshGroups,
}) => {
    const authDispatch = useAuthDispatch();
    const groupsDispatch = useGroupsDispatch();
    const groupId = useGroupIdToEdit();
    const editGroupInputData = useGroupInputData();
    const groupRowIndex = useGroupRowIndexToEdit();
    const organization = orgsManagedTable.filter((org) => org.id === groups[groupRowIndex].orgId)[0];
    const orgAcronym = organization.acronym;
    const [isSubmitting, setIsSubmitting] = useState(false);
    const { accessToken, refreshToken } = useAuthState();
    const [llmEnabledInOrg, setLlmEnabledInOrg] = useState(false);
    const [gpuUsageEnabledInOrg, setGpuUsageEnabledInOrg] = useState(false);
    const [ragEnabledInOrg, setRagEnabledInOrg] = useState(false);

    // its places, saved before the rest of the form (null: they could not be read, and are left as they are)
    const { send } = useAdminApi();
    const [savedPlaces, setSavedPlaces] = useState<GroupPlaces | null>(null);
    const [places, setPlaces] = useState<GroupPlaces | null>(null);
    const [placesProblem, setPlacesProblem] = useState<string | null>(null);
    const [placesConfirmed, setPlacesConfirmed] = useState(false);
    useEffect(() => {
        let mounted = true;
        void send<GroupPlaces>("get", `group_places/${groupId}`).then((answer) => {
            if (!mounted) return;
            if (answer.problem) toast.error(answer.problem);
            setSavedPlaces(answer.data ?? null);
            setPlaces(answer.data ?? null);
        });
        return () => {
            mounted = false;
        };
    }, [send, groupId]);

    useEffect(() => {
        const orgId = groups[groupRowIndex].orgId;
        const selectedOrg = orgsManagedTable.filter((org) => org.id === orgId)[0];
        const llmEnabledInOrg = selectedOrg ? selectedOrg.llmEnabled : false;
        setLlmEnabledInOrg(llmEnabledInOrg);
        const gpuUsageEnabledInOrg = selectedOrg ? selectedOrg.gpuUsageEnabled : false;
        setGpuUsageEnabledInOrg(gpuUsageEnabledInOrg);
        setRagEnabledInOrg(selectedOrg ? selectedOrg.ragEnabled === true : false);
    }, [groupRowIndex, groups, orgsManagedTable]);

    const onSubmit = async (values: any, actions: any) => {
        const orgId = groups[groupRowIndex].orgId;
        const url = `${protocol}://${domainName}/admin_api/group/${orgId}/id/${groupId}`;
        const config = axiosAuth(accessToken);

        if (places && savedPlaces && !samePlaces(places, savedPlaces)) {
            const answer = await send("put", `group_places/${orgId}/${groupId}`, { ...places, confirm: placesConfirmed });
            if (answer.problem) {
                if (answer.status === 409) setPlacesProblem(answer.problem);
                else toast.error(answer.problem);
                actions.setSubmitting(false);
                return;
            }
            setSavedPlaces(places);
            reloadTable("groupPlaces");
        }

        const groupData = {
            name: values.name,
            acronym: values.acronym,
            telegramInvitationLink: values.telegramInvitationLink,
            telegramChatId: values.telegramChatId,
            folderPermission: values.folderPermission,
            natsAccessControl: values.natsAccessControl,
            llmEnabled: values.llmEnabled,
            gpuUsageEnabled: values.gpuUsageEnabled,
            // Not sent when the organization has it disabled: the group keeps
            // its setting, which counts only with the organization's.
            ...(ragEnabledInOrg ? { ragEnabled: values.ragEnabled === true } : {}),
            // images attached to the chat: they go to the LLM, so only with it (off by default)
            ...(llmEnabledInOrg ? { chatAttachmentsEnabled: (values.chatAttachmentsEnabled === true || values.chatAttachmentsEnabled === "true") } : {}),
            timezone: values.timezone ?? "",
        };
        setIsSubmitting(true);

        getAxiosInstance(refreshToken, authDispatch)
            .patch(url, groupData, config)
            .then((response: AxiosResponse<any, any>) => {
                setIsSubmitting(false);
                const data = response.data;
                toast.success(data.message);
                const groupsOptionToShow = { groupsOptionToShow: GROUPS_OPTIONS.TABLE };
                setGroupsOptionToShow(groupsDispatch, groupsOptionToShow);
            })
            .catch((error: AxiosError) => {
                axiosErrorHandler(error, authDispatch);
                backToTable();
            })
            .finally(() => {
                refreshGroups();
                reloadTable("groupsManaged");
                reloadTable("assets");
                reloadTable("sensors");
                reloadTable("groupsMembership");
            });
    };

    const validationSchema = Yup.object().shape({
        name: Yup.string().max(190, "The maximum number of characters allowed is 200").required("Required"),
        acronym: Yup.string().max(25, "The maximum number of characters allowed is 25").required("Required"),
        folderPermission: Yup.string().required("Required"),
        telegramInvitationLink: Yup.string()
            .url("Enter a valid url")
            .max(60, "The maximum number of characters allowed is 60")
            .required("Required"),
        telegramChatId: Yup.string().max(15, "The maximum number of characters allowed is 15").required("Required"),
    });

    const onCancel = (e: SyntheticEvent) => {
        e.preventDefault();
        backToTable();
    };

    return (
        <>
            <FormTitle isSubmitting={isSubmitting}>Edit group</FormTitle>
            <StaticFormContainer>
                <Formik initialValues={editGroupInputData} validationSchema={validationSchema} onSubmit={onSubmit}>
                    {(formik) => (
                        // @ts-ignore
                        <Form>
                            <ControlsContainer>
                                <FieldContainer>
                                    <label>Org acronym</label>
                                    <div>{orgAcronym}</div>
                                </FieldContainer>
                                <FormikControl control="input" label="Group name" name="name" type="text" />
                                <FormikControl control="input" label="Group acronym" name="acronym" type="text" />
                                <FormikControl
                                    control="select"
                                    label="Folder permission"
                                    name="folderPermission"
                                    options={folderPermissionOptions}
                                    type="text"
                                />
                                <FormikControl
                                    control="select"
                                    label="NATS access control"
                                    name="natsAccessControl"
                                    options={natsAccessControlOptions}
                                    type="text"
                                />
                                <FormikControl
                                    control="input"
                                    label="Telegram invitation link"
                                    name="telegramInvitationLink"
                                    type="text"
                                />
                                <FormikControl
                                    control="input"
                                    label="Telegram chat id"
                                    name="telegramChatId"
                                    type="text"
                                />
                                {gpuUsageEnabledInOrg && (
                                    <FormikControl
                                        control="select"
                                        label="GPU Usage"
                                        name="gpuUsageEnabled"
                                        options={enableDisableOptions}
                                        type="text"
                                    />
                                )}{" "}
                                {llmEnabledInOrg && (
                                    <FormikControl
                                        control="select"
                                        label="Large Language Model (LLM)"
                                        name="llmEnabled"
                                        options={enableDisableOptions}
                                        type="text"
                                    />
                                )}{" "}
                                {llmEnabledInOrg && (
                                    <FormikControl
                                        control="select"
                                        label="Chat attachments (photos, documents and tables)"
                                        name="chatAttachmentsEnabled"
                                        options={enableDisableOptions}
                                        type="text"
                                    />
                                )}{" "}
                                {ragEnabledInOrg && (
                                    <FormikControl
                                        control="select"
                                        label="Knowledge base (RAG)"
                                        name="ragEnabled"
                                        options={enableDisableOptions}
                                        type="text"
                                    />
                                )}{" "}
                                <FormikControl
                                    control="select"
                                    label="Time zone"
                                    name="timezone"
                                    options={timeZoneSelectOptions}
                                    type="text"
                                />
                                {places && (
                                    <FormSection title="Places">
                                        <GroupPlacesField
                                            orgId={groups[groupRowIndex].orgId}
                                            value={places}
                                            onChange={(value) => {
                                                setPlaces(value);
                                                setPlacesProblem(null);
                                                setPlacesConfirmed(false);
                                            }}
                                            problem={placesProblem}
                                            confirmed={placesConfirmed}
                                            onConfirm={setPlacesConfirmed}
                                        />
                                    </FormSection>
                                )}
                                <DetailsSection
                                    details={[
                                        { label: "Id", value: groupId },
                                        { label: "Group uid", value: groups[groupRowIndex].groupUid, copy: true },
                                        { label: "Organization id", value: groups[groupRowIndex].orgId },
                                    ]}
                                />
                            </ControlsContainer>
                            <FormButtonsProps
                                onCancel={onCancel}
                                isValid={formik.isValid && !(places && withoutPlaces(places))}
                                isSubmitting={formik.isSubmitting}
                            />
                        </Form>
                    )}
                </Formik>
            </StaticFormContainer>
        </>
    );
};

export default EditGroup;
