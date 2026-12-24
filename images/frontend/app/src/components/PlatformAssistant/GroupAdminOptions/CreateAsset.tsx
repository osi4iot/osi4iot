import { FC, useState, SyntheticEvent, useEffect, useMemo } from "react";
import { isControlRoomAssetType } from "./ControlRoomButton";
import { reloadTable } from "../../../state";
import styled from "styled-components";
import { Formik, Form, FormikProps } from "formik";
import * as Yup from "yup";
import { useAuthState, useAuthDispatch } from "../../../contexts/authContext";
import { IOption, axiosAuth, convertArrayToOptions, getDomainName, getProtocol } from "../../../tools/tools";
import { toast } from "react-toastify";
import FormikControl from "../../Tools/FormikControl";
import FormButtonsProps from "../../Tools/FormButtons";
import FormTitle from "../../Tools/FormTitle";
import { ASSETS_OPTIONS, ASSETS_PREVIOUS_OPTIONS } from "../Utils/platformAssistantOptions";
import { getAxiosInstance } from "../../../tools/axiosIntance";
import axiosErrorHandler from "../../../tools/axiosErrorHandler";
import {
    setAssetBuildingId,
    setAssetGroupId,
    setAssetInputData,
    setAssetsOptionToShow,
    setAssetsPreviousOption,
    useAssetInputData,
    useAssetsDispatch,
} from "../../../contexts/assetsOptions";
import { IOrgOfGroupsManaged } from "../TableColumns/orgsOfGroupsManagedColumns";
import { IGroupManaged } from "../TableColumns/groupsManagedColumns";
import { IAssetType, isTemplateOfOrg } from "../TableColumns/assetTypesColumns";
import { NATURE_OPTIONS } from "../TableColumns/assetsColumns";
import SvgComponent from "../../Tools/SvgComponent";
import { AxiosError, AxiosResponse } from "axios";

import JsonFileField, { mustBeArray } from "../../Tools/JsonFileField";
import { checkAssetTopicsRef } from "../DigitalTwin3DViewer/Pipeline/assetTopics";
import { ControlsContainer, DraggableFormContainer, FormSection } from "../../Tools/FormTools";
import { toMeasurements } from "../../../tools/measurements";
import { followTwinCopy } from "./twinCopyProgress";
import { hasStructure, TEMPLATE_FILE_NAME, templateDevices, templateFiles, twinSummaryText, subtreeSummaryText } from "./assetTemplateStructure";

const WITH_TWIN_OPTIONS = [
    { label: "Make it with the template's viewer data", value: "yes" },
    { label: "No digital twin", value: "no" },
];

const WITH_SUBTREE_OPTIONS = [
    { label: "Make them under the asset", value: "yes" },
    { label: "Only the asset", value: "no" },
];

const AssetLocationContainerDiv = styled.div`
    border: 2px solid #2c3235;
    border-radius: 10px;
    padding: 10px;
    width: 100%;
    margin-bottom: 15px;
`;

const SelectAssetLocationDivButtonContainer = styled.div`
    display: flex;
    margin: 10px 0 10px;
    flex-direction: row;
    justify-content: center;
    align-items: center;
    background-color: #202226;
    width: 100%;
`;

const SelectLocationButton = styled.button`
    background-color: #3274d9;
    padding: 5px 10px;
    margin: 5px 10px;
    color: white;
    border: 1px solid #2c3235;
    border-radius: 10px;
    outline: none;
    cursor: pointer;
    box-shadow: 0 5px #173b70;
    font-size: 14px;
    width: 60%;

    &:hover {
        background-color: #2461c0;
    }

    &:active {
        background-color: #2461c0;
        box-shadow: 0 2px #173b70;
        transform: translateY(4px);
    }
`;

const SvgIconPreviewContainerDiv = styled.div`
    margin: 5px 0;
    width: 100%;
`;

const SvgIconPreviewTitle = styled.div`
    margin-bottom: 5px;
`;

const SvgComponentContainerDiv = styled.div`
    padding: 10px;
    border: 2px solid #2c3235;
    border-radius: 10px;
    width: 100%;
    display: flex;
    flex-direction: row;
    justify-content: center;
    align-items: center;
`;

const defaultTopicsRef = [
    {
        topicRef: "dev2pdb_1",
        topicType: "dev2pdb",
        description: "New asset topic",
        mqttAccessControl: "Pub & Sub",
        messageSchema: {},
    },
];

const defaultSensorsRef = [
    {
        sensorRef: "sensor_1",
        sensorType: "Generic sensor",
        topicRef: "dev2pdb_1",
        description: "New generic sensor",
        measurements: {
            parameter: { type: "number", label: "parameter", units: "-" },
        },
    },
];

const domainName = getDomainName();

// a text kept in the stored form data (fields the context's type does not list)
const storedText = (stored: object, key: string): string | undefined => {
    const value = (stored as Record<string, unknown>)[key];
    return typeof value === "string" && value !== "" ? value : undefined;
};
const protocol = getProtocol();

const findGroupArray = (
    orgsOfGroupManaged: IOrgOfGroupsManaged[],
    groupsManaged: IGroupManaged[],
): Record<string, string[]> => {
    const groupArray: Record<string, string[]> = {};
    for (const group of groupsManaged) {
        const orgAcronym = orgsOfGroupManaged.filter((org) => org.id === group.orgId)[0].acronym;
        if (groupArray[orgAcronym] === undefined) {
            groupArray[orgAcronym] = [];
        }
        if (groupArray[orgAcronym].indexOf(group.acronym) === -1) {
            groupArray[orgAcronym].push(group.acronym);
        }
    }
    return groupArray;
};

const findAssetTypeArray = (
    orgsOfGroupManaged: IOrgOfGroupsManaged[],
    assetTypes: IAssetType[],
): Record<string, string[]> => {
    const assetTypeArray: Record<string, string[]> = {};
    // (a template of the platform is in the list of every organization: stage G3d)
    for (const assetType of assetTypes) {
        for (const org of orgsOfGroupManaged.filter((o) => isTemplateOfOrg(assetType, o.id))) {
            const orgAcronym = org.acronym;
            if (assetTypeArray[orgAcronym] === undefined) {
                assetTypeArray[orgAcronym] = [];
            }
            const type = assetType.type;
            if (assetTypeArray[orgAcronym].indexOf(type) === -1) {
                assetTypeArray[orgAcronym].push(type);
            }
        }
    }
    return assetTypeArray;
};

const NatureHint = styled.div`
    font-size: 12px;
    color: #9aa3ad;
    margin: -6px 0 10px;
    max-width: 420px;
`;

interface InitialAssetData {
    orgAcronym: string;
    groupAcronym: string;
    assetType: string;
    description: string;
    longitude: number;
    latitude: number;
    nature: "physical" | "conceptual";
    iconRadio: number;
    iconSizeFactor: number;
    topicsRef: string;
    sensorsRef: string;
    topicsRefFileName: string;
    topicsRefLastModified: string;
    sensorsRefFileName: string;
    sensorsRefLastModified: string;
    // "yes" | "no": a digital twin with its template's viewer data (stage G3c)
    withTwin: string;
    withSubtree: string;
}

type FormikType = FormikProps<InitialAssetData>;

interface CreateAssetProps {
    backToTable: () => void;
    refreshAssets: () => void;
    orgsOfGroupManaged: IOrgOfGroupsManaged[];
    groupsManaged: IGroupManaged[];
    assetTypes: IAssetType[];
    selectLocationOption: () => void;
}

const CreateAsset: FC<CreateAssetProps> = ({
    backToTable,
    refreshAssets,
    orgsOfGroupManaged,
    groupsManaged,
    assetTypes: allAssetTypes,
    selectLocationOption,
}) => {
    // the types of the control rooms are only theirs (Create control room)
    const assetTypes = useMemo(() => allAssetTypes.filter((t) => !isControlRoomAssetType(t.type)), [allAssetTypes]);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();
    const assetsDispatch = useAssetsDispatch();
    const [orgOptions, setOrgOptions] = useState<IOption[]>([]);
    const [groupArray, setGroupArray] = useState<Record<string, string[]>>({});
    const [groupOptions, setGroupOptions] = useState<IOption[]>([]);
    const [assetTypeArray, setAssetTypeArray] = useState<Record<string, string[]>>({});
    const [assetTypeOptions, setAssetTypeOptions] = useState<IOption[]>([]);
    const initialOrg = orgsOfGroupManaged[0];
    const storedAssetData = useAssetInputData();
    const storedOrgAcronym = storedAssetData.orgAcronym;
    const storedGroupAcronym = storedAssetData.groupAcronym;
    const storedAssetType = storedAssetData.assetType;
    const initialGroup = groupsManaged.filter((group) => group.orgId === initialOrg.id)[0];
    const initialAssetType = assetTypes.filter((item) => isTemplateOfOrg(item, initialOrg.id))[0];
    const storedIconSvgString = storedAssetData.iconSvgString;
    const [iconSvgString, setIconSvgString] = useState(
        storedIconSvgString !== "" ? storedIconSvgString : initialAssetType.iconSvgString,
    );

    const initialTemplate = storedAssetType !== ""
        ? assetTypes.find((item) => isTemplateOfOrg(item, initialOrg.id) && item.type === storedAssetType)
        : initialAssetType;
    const initialFiles = initialTemplate && hasStructure(initialTemplate) ? templateFiles(initialTemplate) : null;
    const initialAssetData = {
        orgAcronym: storedOrgAcronym !== "" ? storedOrgAcronym : initialOrg.acronym,
        groupAcronym: storedGroupAcronym !== "" ? storedGroupAcronym : initialGroup.acronym,
        assetType: storedAssetType !== "" ? storedAssetType : initialAssetType.type,
        description: storedAssetData.description,
        longitude: storedAssetData.longitude,
        latitude: storedAssetData.latitude,
        nature: storedAssetData.nature ?? ("physical" as const),
        iconRadio: storedAssetData.iconRadio,
        iconSizeFactor: storedAssetData.iconSizeFactor,
        // the files chosen before going to "Select location" are kept (with their names)
        // (or those of the first template, when it has them: stage G3b)
        topicsRef: storedText(storedAssetData, "topicsRef") ?? initialFiles?.topicsRef ?? JSON.stringify(defaultTopicsRef, null, 4),
        sensorsRef: storedText(storedAssetData, "sensorsRef") ?? initialFiles?.sensorsRef ?? JSON.stringify(defaultSensorsRef, null, 4),
        topicsRefFileName: storedText(storedAssetData, "topicsRefFileName") ?? (initialFiles ? TEMPLATE_FILE_NAME : "Default"),
        topicsRefLastModified: storedText(storedAssetData, "topicsRefLastModified") ?? "-",
        sensorsRefFileName: storedText(storedAssetData, "sensorsRefFileName") ?? (initialFiles ? TEMPLATE_FILE_NAME : "Default"),
        sensorsRefLastModified: storedText(storedAssetData, "sensorsRefLastModified") ?? "-",
        withTwin: storedText(storedAssetData, "withTwin") ?? "yes",
        withSubtree: storedText(storedAssetData, "withSubtree") ?? "yes",
    };

    useEffect(() => {
        if (assetTypes.length !== 0) {
            const orgArray = orgsOfGroupManaged.map((org) => org.acronym);
            setOrgOptions(convertArrayToOptions(orgArray));
            const groupArray = findGroupArray(orgsOfGroupManaged, groupsManaged);
            setGroupArray(groupArray);
            // the organization of the form: the one chosen before "Select location", if any (with the first
            // organization's lists, its group and asset type were not among the options and showed empty)
            const orgAcronym =
                storedOrgAcronym !== "" && groupArray[storedOrgAcronym] ? storedOrgAcronym : orgsOfGroupManaged[0].acronym;
            const groupsForOrgSelected = groupArray[orgAcronym] ?? [];
            setGroupOptions(convertArrayToOptions(groupsForOrgSelected));
            const assetTypeArray = findAssetTypeArray(orgsOfGroupManaged, assetTypes);
            setAssetTypeArray(assetTypeArray);
            const assetTypesForOrgSelected = assetTypeArray[orgAcronym] ?? [];
            setAssetTypeOptions(convertArrayToOptions(assetTypesForOrgSelected));
        }
    }, [assetTypes, groupsManaged, orgsOfGroupManaged, storedOrgAcronym]);

    const handleChangeOrg = (e: { value: string }, formik: FormikType) => {
        const orgAcronym = e.value;
        formik.setFieldValue("orgAcronym", orgAcronym);
        const groupsForOrgSelected = groupArray[orgAcronym];
        setGroupOptions(convertArrayToOptions(groupsForOrgSelected));
        const groupAcronym = groupsForOrgSelected[0];
        formik.setFieldValue("groupAcronym", groupAcronym);
        const assetTypesForOrgSelected = assetTypeArray[orgAcronym];
        setAssetTypeOptions(convertArrayToOptions(assetTypesForOrgSelected));
        const assetType = assetTypesForOrgSelected[0];
        formik.setFieldValue("assetType", assetType);
        const orgId = orgsOfGroupManaged.filter((org) => org.acronym === orgAcronym)[0].id;
        const iconSvgString = assetTypes.filter((item) => isTemplateOfOrg(item, orgId) && item.type === assetType)[0]
            .iconSvgString;
        setIconSvgString(iconSvgString);
    };

    const handleChangeAssetType = (e: { value: string }, formik: FormikType) => {
        const assetType = e.value;
        const orgAcronym = formik.values.orgAcronym;
        const orgId = orgsOfGroupManaged.filter((org) => org.acronym === orgAcronym)[0].id;
        const template = assetTypes.filter((item) => isTemplateOfOrg(item, orgId) && item.type === assetType)[0];
        setIconSvgString(template.iconSvgString);
        formik.setFieldValue("assetType", assetType);
        // the asset copies its template (stage G3a): its nature too, which can still be changed here
        formik.setFieldValue("nature", template.nature === "conceptual" ? "conceptual" : "physical");
        // and its topics, sensors and devices (stage G3b), which can still be edited here
        if (hasStructure(template)) {
            const files = templateFiles(template);
            formik.setFieldValue("topicsRef", files.topicsRef);
            formik.setFieldValue("sensorsRef", files.sensorsRef);
            formik.setFieldValue("topicsRefFileName", TEMPLATE_FILE_NAME);
            formik.setFieldValue("sensorsRefFileName", TEMPLATE_FILE_NAME);
        } else if (formik.values.topicsRefFileName === TEMPLATE_FILE_NAME) {
            formik.setFieldValue("topicsRef", JSON.stringify(defaultTopicsRef, null, 4));
            formik.setFieldValue("sensorsRef", JSON.stringify(defaultSensorsRef, null, 4));
            formik.setFieldValue("topicsRefFileName", "Default");
            formik.setFieldValue("sensorsRefFileName", "Default");
        }
    };

    useEffect(() => {
        const assetsPreviousOption = { assetsPreviousOption: ASSETS_PREVIOUS_OPTIONS.CREATE_ASSET };
        setAssetsPreviousOption(assetsDispatch, assetsPreviousOption);
    }, [assetsDispatch]);

    const onSubmit = (values: any, actions: any) => {
        const groupId = groupsManaged.filter((group) => group.acronym === values.groupAcronym)[0].id;
        const url = `${protocol}://${domainName}/admin_api/asset/${groupId}`;
        const config = axiosAuth(accessToken);

        const orgId = orgsOfGroupManaged.filter((org) => org.acronym === values.orgAcronym)[0].id;
        const assetTypeId = assetTypes.filter(
            (assetType) => isTemplateOfOrg(assetType, orgId) && assetType.type === values.assetType,
        )[0].id;

        if (typeof (values as any).longitude === "string") {
            (values as any).longitude = parseFloat((values as any).longitude);
        }
        if (typeof (values as any).latitude === "string") {
            (values as any).latitude = parseFloat((values as any).latitude);
        }

        if (typeof (values as any).iconRadio === "string") {
            (values as any).iconRadio = parseFloat((values as any).iconRadio);
        }

        if (typeof (values as any).iconSizeFactor === "string") {
            (values as any).iconSizeFactor = parseFloat((values as any).iconSizeFactor);
        }

        const topicsRef = JSON.parse(values.topicsRef);
        for (const topicRef of topicsRef) {
            // esquema de mensaje (solo se usa en los tipos que escribe el usuario); payloadJsonSchema en archivos
            // de versiones anteriores, a veces ya como texto
            const messageSchema = topicRef.messageSchema ?? topicRef.payloadJsonSchema ?? {};
            topicRef.messageSchema = typeof messageSchema === "string" ? messageSchema : JSON.stringify(messageSchema);
            delete topicRef.payloadJsonSchema;
            // campos de S3 de archivos antiguos: el tópico ya no los tiene
            delete topicRef.requireS3Storage;
            delete topicRef.s3Folder;
            delete topicRef.parquetSchema;
        }

        const sensorsRef = JSON.parse(values.sensorsRef);
        for (const sensorRef of sensorsRef) {
            // los archivos de versiones anteriores traen payloadJsonSchema (JSON schema): se convierte
            sensorRef.measurements = JSON.stringify(toMeasurements(sensorRef.measurements ?? sensorRef.payloadJsonSchema));
            delete sensorRef.payloadJsonSchema;
        }

        const template = assetTypes.find((item) => item.id === assetTypeId);
        const devices = template && values.topicsRefFileName === TEMPLATE_FILE_NAME ? templateDevices(template, topicsRef) : [];

        // a conceptual asset (the frame of a content) has no position: docs/grafo_assets.md §18
        const conceptual = values.nature === "conceptual";
        const assetData = {
            assetTypeId,
            description: values.description,
            iconRadio: values.iconRadio,
            iconSizeFactor: values.iconSizeFactor,
            longitude: conceptual ? 0 : values.longitude,
            latitude: conceptual ? 0 : values.latitude,
            nature: conceptual ? "conceptual" : "physical",
            topicsRef,
            sensorsRef,
            // the template's devices, when its topics were taken (stage G3b)
            ...(devices.length ? { devices } : {}),
            // the template's digital twin (stage G3c), when it has one
            ...(twinSummaryText(template) ? { withTwin: values.withTwin !== "no" } : {}),
            // its folders and subassets (stage G3e), when it has them
            ...(subtreeSummaryText(template) ? { withSubtree: values.withSubtree !== "no" } : {}),
        };

        setIsSubmitting(true);
        getAxiosInstance(refreshToken, authDispatch)
            .post(url, assetData, config)
            .then((response: AxiosResponse<any, any>) => {
                const data = response.data;
                toast.success(data.message);
                // the server copies the viewer data of its template's digital twin (stage G3c2)
                if (data.digitalTwinId && data.twinFiles > 0) {
                    followTwinCopy(async () =>
                        (await getAxiosInstance(refreshToken, authDispatch).get(
                            `${protocol}://${domainName}/admin_api/asset_twin_copy/${groupId}/${data.assetId}`,
                            config,
                        )).data,
                    );
                }
                const assetsOptionToShow = { assetsOptionToShow: ASSETS_OPTIONS.TABLE };
                setIsSubmitting(false);
                setAssetsOptionToShow(assetsDispatch, assetsOptionToShow);
            })
            .catch((error: AxiosError) => {
                axiosErrorHandler(error, authDispatch);
                backToTable();
            })
            .finally(() => {
                refreshAssets();
                reloadTable("assetTopics");
                reloadTable("sensors");
                reloadTable("topics");
                reloadTable("dashboards");
            });
    };

    const validationSchema = Yup.object().shape({
        description: Yup.string().max(190, "The maximum number of characters allowed is 190").required("Required"),
        longitude: Yup.number()
            .moreThan(-180, "The minimum value of longitude is -180")
            .lessThan(180, "The maximum value of longitude is 180")
            .required("Required"),
        latitude: Yup.number()
            .moreThan(-90, "The minimum value of latitude is -90")
            .lessThan(90, "The maximum value of latitude is 90")
            .required("Required"),
        iconRadio: Yup.number()
            .min(0.2, "The minimum value of the icon ratio is 0.2m")
            .max(2, "The maximum value of the icon ratio is 2m")
            .required("Required"),
        iconSizeFactor: Yup.number()
            .min(0.1, "The minimum value of the icon size factor is 0.1")
            .max(2, "The maximum value of the icon size factor is 2")
            .required("Required"),
    });

    const onCancel = (e: SyntheticEvent) => {
        e.preventDefault();
        backToTable();
    };

    const selectLocation = (initialAssetData: InitialAssetData) => {
        const orgId = orgsOfGroupManaged.filter((org) => org.acronym === initialAssetData.orgAcronym)[0].id;
        const group = groupsManaged.filter((group) => group.acronym === initialAssetData.groupAcronym)[0];
        if (!group) {
            const warningMessage =
                "The groupId indicated not exists or not corresponds to a group managed by the user.";
            toast.warning(warningMessage);
        } else {
            const assetInputData = {
                orgAcronym: initialAssetData.orgAcronym,
                orgId,
                groupAcronym: initialAssetData.groupAcronym,
                groupId: group.id,
                assetUid: "",
                assetType: initialAssetData.assetType,
                description: initialAssetData.description,
                iconRadio: parseFloat(initialAssetData.iconRadio as unknown as string),
                iconSizeFactor: parseFloat(initialAssetData.iconSizeFactor as unknown as string),
                longitude: parseFloat(initialAssetData.longitude as unknown as string),
                latitude: parseFloat(initialAssetData.latitude as unknown as string),
                iconSvgString,
                topicsRef: initialAssetData.topicsRef,
                sensorsRef: initialAssetData.sensorsRef,
                topicsRefFileName: initialAssetData.topicsRefFileName,
                topicsRefLastModified: initialAssetData.topicsRefLastModified,
                sensorsRefFileName: initialAssetData.sensorsRefFileName,
                sensorsRefLastModified: initialAssetData.sensorsRefLastModified,
                withTwin: initialAssetData.withTwin,
                withSubtree: initialAssetData.withSubtree,
            };
            if (group.featureIndex === 0) {
                const warningMessage = "The group containing the asset does not have a defined space.";
                toast.warning(warningMessage);
            } else {
                const assetInputFormData = { assetInputFormData: assetInputData };
                setAssetInputData(assetsDispatch, assetInputFormData);
                const assetGroupId = { assetGroupId: group.id };
                setAssetGroupId(assetsDispatch, assetGroupId);
                const buildingId = orgsOfGroupManaged.filter((org) => org.id === group.orgId)[0].buildingId;
                const assetBuildingId = { assetBuildingId: buildingId };
                setAssetBuildingId(assetsDispatch, assetBuildingId);
                selectLocationOption();
            }
        }
    };

    return (
        <>
            <FormTitle isSubmitting={isSubmitting}>Create asset</FormTitle>
            <DraggableFormContainer>
                <Formik initialValues={initialAssetData} validationSchema={validationSchema} onSubmit={onSubmit}>
                    {(formik) => (
                        // @ts-ignore
                        <Form>
                            <ControlsContainer>
                                <FormikControl
                                    control="select"
                                    label="Org acronym"
                                    name="orgAcronym"
                                    options={orgOptions}
                                    type="text"
                                    onChange={(e) => handleChangeOrg(e, formik)}
                                />
                                <FormikControl
                                    control="select"
                                    label="Group acronym"
                                    name="groupAcronym"
                                    options={groupOptions}
                                    type="text"
                                />
                                <FormikControl
                                    control="select"
                                    label="Asset template"
                                    name="assetType"
                                    options={assetTypeOptions}
                                    type="text"
                                    onChange={(e) => handleChangeAssetType(e, formik)}
                                />
                                {iconSvgString !== "" && (
                                    <SvgIconPreviewContainerDiv>
                                        <SvgIconPreviewTitle>Icon preview</SvgIconPreviewTitle>
                                        <SvgComponentContainerDiv>
                                            <SvgComponent
                                                svgString={iconSvgString}
                                                imgWidth="100"
                                                imgHeight="100"
                                                backgroundColor="#202226"
                                            />
                                        </SvgComponentContainerDiv>
                                    </SvgIconPreviewContainerDiv>
                                )}
                                <FormikControl control="input" label="Description" name="description" type="text" />
                                <FormikControl control="select" label="Nature" name="nature" options={NATURE_OPTIONS} type="text" />
                                {(() => {
                                    // the digital twin of its template (stage G3c): the server makes it and copies its
                                    // viewer data
                                    const orgId = orgsOfGroupManaged.find((org) => org.acronym === formik.values.orgAcronym)?.id;
                                    const template = assetTypes.find((item) => isTemplateOfOrg(item, orgId) && item.type === formik.values.assetType);
                                    const text = twinSummaryText(template);
                                    if (!text) return null;
                                    return (
                                        <FormikControl
                                            control="select"
                                            label={`Digital twin (${text})`}
                                            name="withTwin"
                                            options={WITH_TWIN_OPTIONS}
                                            type="text"
                                        />
                                    );
                                })()}
                                {(() => {
                                    // the folders and subassets of its template (stage G3e)
                                    const orgId = orgsOfGroupManaged.find((org) => org.acronym === formik.values.orgAcronym)?.id;
                                    const template = assetTypes.find((item) => isTemplateOfOrg(item, orgId) && item.type === formik.values.assetType);
                                    const text = subtreeSummaryText(template);
                                    if (!text) return null;
                                    return (
                                        <FormikControl
                                            control="select"
                                            label={`Folders and subassets (${text})`}
                                            name="withSubtree"
                                            options={WITH_SUBTREE_OPTIONS}
                                            type="text"
                                        />
                                    );
                                })()}
                                {formik.values.nature === "conceptual" && (
                                    <NatureHint>
                                        The frame of a content (a topic of a course): no position, not on the maps, no geolocation
                                        sensors. It may have folders, subassets, other sensors and a digital twin.
                                    </NatureHint>
                                )}
                                <FormSection title={formik.values.nature === "conceptual" ? "Icon size" : "Asset location and icon size"}>
                                <AssetLocationContainerDiv>
                                    {formik.values.nature !== "conceptual" && (
                                        <>
                                            <FormikControl control="input" label="Longitude" name="longitude" type="text" />
                                            <FormikControl control="input" label="Latitude" name="latitude" type="text" />
                                        </>
                                    )}
                                    <FormikControl control="input" label="Icon ratio" name="iconRadio" type="text" />
                                    <FormikControl
                                        control="input"
                                        label="Icon size factor"
                                        name="iconSizeFactor"
                                        type="text"
                                    />
                                    {formik.values.nature !== "conceptual" && (
                                        <SelectAssetLocationDivButtonContainer>
                                            <SelectLocationButton
                                                type="button"
                                                onClick={() => selectLocation(formik.values)}
                                            >
                                                Select location
                                            </SelectLocationButton>
                                        </SelectAssetLocationDivButtonContainer>
                                    )}
                                </AssetLocationContainerDiv>
                                </FormSection>
                                <JsonFileField
                                    name="topicsRef"
                                    label="Topic references"
                                    initialSourceLabel="Default"
                                    resetValue={JSON.stringify(defaultTopicsRef, null, 4)}
                                    downloadFileName="topic_references.json"
                                    check={checkAssetTopicsRef}
                                    fileNameField="topicsRefFileName"
                                    lastModifiedField="topicsRefLastModified"
                                />
                                <JsonFileField
                                    name="sensorsRef"
                                    label="Sensor references"
                                    initialSourceLabel="Default"
                                    resetValue={JSON.stringify(defaultSensorsRef, null, 4)}
                                    downloadFileName="sensor_references.json"
                                    check={mustBeArray}
                                    fileNameField="sensorsRefFileName"
                                    lastModifiedField="sensorsRefLastModified"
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
            </DraggableFormContainer>
        </>
    );
};

export default CreateAsset;
