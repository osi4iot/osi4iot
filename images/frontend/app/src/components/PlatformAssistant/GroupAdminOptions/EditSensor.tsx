import { FC, useState, SyntheticEvent, useEffect } from "react";
import { useTable } from "../../../state";
import styled from "styled-components";
import { Formik, Form, FormikProps } from "formik";
import * as Yup from "yup";
import { useAuthState, useAuthDispatch } from "../../../contexts/authContext";
import { IOption, axiosAuth, convertArrayToOptions, getDomainName, getProtocol } from "../../../tools/tools";
import { toast } from "react-toastify";
import FormikControl from "../../Tools/FormikControl";
import FormButtonsProps from "../../Tools/FormButtons";
import FormTitle from "../../Tools/FormTitle";
import { SENSORS_OPTIONS } from "../Utils/platformAssistantOptions";
import {
    setSensorsOptionToShow,
    useSensorIdToEdit,
    useSensorRowIndexToEdit,
    useSensorsDispatch,
} from "../../../contexts/sensorsOptions";
import { ISensor } from "../TableColumns/sensorsColumns";
import { getAxiosInstance } from "../../../tools/axiosIntance";
import axiosErrorHandler from "../../../tools/axiosErrorHandler";
import SvgComponent from "../../Tools/SvgComponent";
import { ISensorType } from "../TableColumns/sensorTypesColumns";
import IAssetTopic from "../TableColumns/assetTopics.interface";
import { FieldContainer } from "./EditAsset";
import { AxiosResponse, AxiosError } from "axios";

// CodeMirror imports
import CodeMirror, { keymap } from "@uiw/react-codemirror";
import { indentUnit, indentOnInput } from "@codemirror/language";
import { completionKeymap } from "@codemirror/autocomplete";
import { indentWithTab } from "@codemirror/commands";
import { json } from "@codemirror/lang-json";
import { oneDark } from "@codemirror/theme-one-dark";
import { CodeMirrorWrapper } from "../../Tools/CodeMirrorWrapper";
import { ControlsContainer, DraggableFormContainer, FieldErrorScroller } from "../../Tools/FormTools";
import { ReIndentCommand } from "../DigitalTwin3DViewer/Pipeline/types";
import { measurementsText, measurementsTextError, toMeasurements } from "../../../tools/measurements";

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

const findSensorTypeArray = (sensorTypes: ISensorType[]): string[] => {
    const sensorTypeArray = sensorTypes.map((sensorType) => sensorType.type);
    return sensorTypeArray;
};

const findTopicRefArray = (assetTopics: IAssetTopic[]): string[] => {
    const topicRefArray = assetTopics.map((assetTopic) => assetTopic.topicRef);
    return topicRefArray;
};

const domainName = getDomainName();
const protocol = getProtocol();

interface InitialSensorData {
    topicRef: string;
    sensorType: string;
    description: string;
    measurements: string;
}

type FormikType = FormikProps<InitialSensorData>;

interface EdiSensorProps {
    sensors: ISensor[];
    backToTable: () => void;
    refreshSensors: () => void;
}

const EditSensor: FC<EdiSensorProps> = ({ sensors, backToTable, refreshSensors }) => {
    const [isSubmitting, setIsSubmitting] = useState(false);
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();
    const sensorsDispatch = useSensorsDispatch();
    const sensorRowIndex = useSensorRowIndexToEdit();
    const storedSensor = sensors[sensorRowIndex];
    const assetTopics = useTable("assetTopics");
    const assetId = storedSensor.assetId;
    const assetTopicsFiltered = assetTopics.filter((assetTopic) => assetTopic.assetId === assetId);
    const sensorTypes = useTable("sensorTypes");
    const orgId = storedSensor.orgId;
    const groupsManaged = useTable("groupsManaged");
    const groupId = sensors[sensorRowIndex].groupId;
    const group = groupsManaged.filter((groupManaged) => groupManaged.id === groupId)[0];
    const groupAcronym = group.acronym;
    const orgsOfGroupsManaged = useTable("orgsOfGroupsManaged");
    const organization = orgsOfGroupsManaged.filter((org) => org.id === group.orgId)[0];
    const orgAcronym = organization.acronym;
    const sensorTypesFiltered = sensorTypes.filter((sensorType) => sensorType.orgId === orgId);
    const assets = useTable("assets");
    const sensorId = useSensorIdToEdit();
    const sensorAsset = assets.filter((asset) => asset.id === assetId)[0];
    const assetName = `Asset_${sensorAsset.assetUid}`;
    const assetDescription = sensorAsset.description;
    // its template, by id (stage G3a): the sensor keeps a copy of it, and it may have been renamed or deleted since
    const sensorTypeId = storedSensor.sensorTypeId;
    const initSensorType = sensorTypes.find((sensorType) => sensorType.id === sensorTypeId);
    const [iconSvgString, setIconSvgString] = useState(storedSensor.iconSvgString || initSensorType?.iconSvgString || "");
    const [sensorTypeOptions, setSensorTypeOptions] = useState<IOption[]>([]);
    const [topicRefOptions, setTopicRefOptions] = useState<IOption[]>([]);

    useEffect(() => {
        const sensorTypesFiltered = sensorTypes.filter((sensorType) => sensorType.orgId === orgId);
        const sensorTypeArray = findSensorTypeArray(sensorTypesFiltered);
        // without its template, its own copy is kept while another template is not chosen
        if (!initSensorType && storedSensor.sensorType && !sensorTypeArray.includes(storedSensor.sensorType)) {
            sensorTypeArray.unshift(storedSensor.sensorType);
        }
        setSensorTypeOptions(convertArrayToOptions(sensorTypeArray));
        const assetTopicsFiltered = assetTopics.filter((assetTopic) => assetTopic.assetId === assetId);
        const topicRefArray = findTopicRefArray(assetTopicsFiltered);
        setTopicRefOptions(convertArrayToOptions(topicRefArray));
    }, [assetId, assetTopics, orgId, sensorTypes]);

    const handleChangeSensorType = (e: { value: string }, formik: FormikType) => {
        const sensorType = e.value;
        formik.setFieldValue("sensorType", sensorType);
        const sensorTypeSelected = sensorTypesFiltered.find((item) => item.type === sensorType);
        if (!sensorTypeSelected) {
            setIconSvgString(storedSensor.iconSvgString ?? "");
            return;
        }
        setIconSvgString(sensorTypeSelected.iconSvgString);
        const measurements = measurementsText(sensorTypeSelected.defaultMeasurements);
        formik.setFieldValue("measurements", measurements);
    };

    const onSubmit = (values: any, actions: any) => {
        const url = `${protocol}://${domainName}/admin_api/sensor/${groupId}/id/${sensorId}`;
        const config = axiosAuth(accessToken);
        setIsSubmitting(true);

        const topicId = assetTopicsFiltered.filter((assetTopic) => assetTopic.topicRef === values.topicRef)[0].topicId;
        // the template chosen; the same one (or none, if it was deleted) keeps the sensor's copy
        const sensorTypeId = sensorTypesFiltered.find((sensorType) => sensorType.type === values.sensorType)?.id ?? initSensorType?.id ?? null;
        const sensorData = {
            topicId,
            description: values.description,
            sensorTypeId,
            measurements: JSON.stringify(toMeasurements(values.measurements)),
        };

        getAxiosInstance(refreshToken, authDispatch)
            .patch(url, sensorData, config)
            .then((response: AxiosResponse<any, any>) => {
                const data = response.data;
                toast.success(data.message);
                const sensorsOptionToShow = { sensorsOptionToShow: SENSORS_OPTIONS.TABLE };
                setIsSubmitting(false);
                setSensorsOptionToShow(sensorsDispatch, sensorsOptionToShow);
            })
            .catch((error: AxiosError) => {
                axiosErrorHandler(error, authDispatch);
                backToTable();
            })
            .finally(() => {
                refreshSensors();
            });
    };

    const initialSensorData = {
        topicRef: assetTopicsFiltered.filter((assetTopic) => assetTopic.topicId === storedSensor.topicId)[0].topicRef,
        sensorType: initSensorType?.type ?? storedSensor.sensorType,
        description: storedSensor.description,
        measurements: measurementsText(storedSensor.measurements),
    };

    const validationSchema = Yup.object().shape({
        description: Yup.string().max(190, "The maximum number of characters allowed is 190").required("Required"),
        measurements: Yup.string()
            .required("Required")
            .test("measurements", (value, context) => {
                const error = measurementsTextError(value);
                return error ? context.createError({ message: error }) : true;
            }),
    });

    const onCancel = (e: SyntheticEvent) => {
        e.preventDefault();
        backToTable();
    };

    return (
        <>
            <FormTitle isSubmitting={isSubmitting}>Edit sensor</FormTitle>
            <DraggableFormContainer>
                <Formik initialValues={initialSensorData} validationSchema={validationSchema} onSubmit={onSubmit}>
                    {(formik) => (
                        // @ts-ignore
                        <Form>
                            <ControlsContainer>
                                <FieldContainer>
                                    <label>Org acronym</label>
                                    <div>{orgAcronym}</div>
                                </FieldContainer>
                                <FieldContainer>
                                    <label>Group acronym</label>
                                    <div>{groupAcronym}</div>
                                </FieldContainer>
                                <FieldContainer>
                                    <label>Asset name</label>
                                    <div>{assetName}</div>
                                </FieldContainer>
                                <FieldContainer>
                                    <label>Asset description</label>
                                    <div>{assetDescription}</div>
                                </FieldContainer>
                                <FormikControl
                                    control="input"
                                    label="Sensor description"
                                    name="description"
                                    type="text"
                                />
                                <FormikControl
                                    control="select"
                                    label="Topic reference"
                                    name="topicRef"
                                    options={topicRefOptions}
                                    type="text"
                                />
                                <FormikControl
                                    control="select"
                                    label="Sensor template"
                                    name="sensorType"
                                    options={sensorTypeOptions}
                                    type="text"
                                    onChange={(e) => handleChangeSensorType(e, formik)}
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
                                <CodeMirrorWrapper fontSize="14px">
                                    <label>Measurements</label>
                                    <div className="cm-wrapper">
                                        <CodeMirror
                                            value={formik.values.measurements}
                                            height="300px"
                                            theme={oneDark}
                                            extensions={[
                                                json(),
                                                indentUnit.of("    "),
                                                indentOnInput(),
                                                keymap.of([...completionKeymap, indentWithTab, ReIndentCommand]),
                                            ]}
                                            onChange={(value) => {
                                                formik.setFieldValue("measurements", value);
                                            }}
                                            onBlur={() => {
                                                formik.setFieldTouched("measurements", true);
                                            }}
                                            basicSetup={{
                                                lineNumbers: true,
                                                foldGutter: true,
                                                bracketMatching: true,
                                                closeBrackets: true,
                                                syntaxHighlighting: true,
                                                autocompletion: true,
                                                tabSize: 4,
                                                searchKeymap: true,
                                            }}
                                        />
                                    </div>
                                    <FieldErrorScroller name="measurements" />
                                </CodeMirrorWrapper>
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

export default EditSensor;
