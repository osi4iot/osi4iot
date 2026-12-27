import { FC, useState, SyntheticEvent, useEffect } from 'react';
import styled from "styled-components";
import { Formik, Form, FormikProps } from 'formik';
import * as Yup from 'yup';
import { useAuthState, useAuthDispatch } from '../../../contexts/authContext';
import { axiosAuth, getDomainName, getProtocol } from "../../../tools/tools";
import { toast } from "react-toastify";
import FormikControl from "../../Tools/FormikControl";
import FormButtonsProps from "../../Tools/FormButtons";
import DetailsSection from "../Utils/DetailsSection";
import FormTitle from "../../Tools/FormTitle";
import { NATURE_OPTIONS } from "../TableColumns/assetsColumns";

// an asset made with a template keeps a copy of it: its icon, marker, geolocation mode and state format
const APPLY_TO_EXISTING_OPTIONS = [
    { label: "No: the assets made with it keep their copy", value: "no" },
    { label: "Yes: copy the template again to the assets made with it", value: "yes" },
];
// the twins already made with it are theirs: only new assets stop getting one
const REMOVE_TWIN_OPTIONS = [
    { label: "Keep it: new assets get a digital twin with its viewer data", value: "no" },
    { label: "Remove it from the template (the twins already made stay)", value: "yes" },
];
import { twinSummaryText } from '../GroupAdminOptions/assetTemplateStructure';
import { ASSET_TYPES_OPTIONS } from '../Utils/platformAssistantOptions';
import { getAxiosInstance } from '../../../tools/axiosIntance';
import axiosErrorHandler from '../../../tools/axiosErrorHandler';
import SvgComponent from '../../Tools/SvgComponent';
import { useFilePicker } from '../../../tools/useFilePicker';
import FileDrop from "../../Tools/FileDrop";
import { setAssetTypesOptionToShow, useAssetTypeIdToEdit, useAssetTypeRowIndexToEdit, useAssetTypesDispatch } from '../../../contexts/assetTypesOptions';
import { IAssetType } from '../TableColumns/assetTypesColumns';
import { IOrgManaged } from '../TableColumns/organizationsManagedColumns';
import { cleanSvgString, generateAssetTypeMarker } from '../../../tools/generateAssetTypeMarker';
import { AxiosResponse, AxiosError } from 'axios';
import { ControlsContainer, StaticFormContainer, FormSection } from "../../Tools/FormTools";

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

const FileSelectionContainer = styled.div`
    width: 100%;
`;

const DataFileContainer = styled.div`
    border: 2px solid #2c3235;
    border-radius: 10px;
    padding: 10px;
    width: 100%;
    margin-bottom: 20px;
`;

const SelectDataFilenButtonContainer = styled.div`
    display: flex;
    margin-bottom: 10px;
    flex-direction: row;
    justify-content: center;
	align-items: center;
    background-color: #202226;
    width: 100%;
`;

const FileButton = styled.button`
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
    width: 40%;

	&:hover {
		background-color: #2461c0;
	}

	&:active {
		background-color: #2461c0;
		box-shadow: 0 2px #173b70;
		transform: translateY(4px);
	}
`;

const FieldContainer = styled.div`
    margin: 20px 0 10px 0;

    display: flex;
    flex-direction: column;
    justify-content: flex-start;
    align-items: flex-start;
    width: 100%;

    & label {
        font-size: 12px;
        margin: 0 0 5px 3px;
        width: 100%;
    }

    & div {
        font-size: 14px;
        background-color: #0c0d0f;
        border: 2px solid #2c3235;
        padding: 5px;
        margin-left: 2px;
        color: white;
        width: 100%;
    }
`;

const geolocationModeOptions = [
    {
        label: "Static",
        value: "static"
    },
    {
        label: "Dynamic",
        value: "dynamic"
    }
];

const selectFile = (openFileSelector: () => void, clear: () => void) => {
    clear();
    openFileSelector();
}

const domainName = getDomainName();
const protocol = getProtocol();


interface IFormikValues {
    type: string;
    geolocationMode: string;
    assetStateFormat: string;
    nature: string;
    structure: string;
    applyToExisting: string;
    removeTwin: string;
}

type FormikType = FormikProps<IFormikValues>

interface EditAssetTypeProps {
    orgsManagedTable: IOrgManaged[];
    assetTypes: IAssetType[];
    backToTable: () => void;
    refreshAssetTypes: () => void;
}

const EditAssetType: FC<EditAssetTypeProps> = ({
    orgsManagedTable,
    assetTypes,
    backToTable,
    refreshAssetTypes
}) => {
    const [isSubmitting, setIsSubmitting] = useState(false);
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();
    const assetTypesDispatch = useAssetTypesDispatch();
    const assetTypeId = useAssetTypeIdToEdit();
    const assetTypeRowIndex = useAssetTypeRowIndexToEdit();
    // a template of the platform (stage G3d) is edited through any organization of the user
    const isPlatformTemplate = assetTypes[assetTypeRowIndex].orgId === null || assetTypes[assetTypeRowIndex].orgId === undefined;
    const orgId = assetTypes[assetTypeRowIndex].orgId ?? orgsManagedTable[0]?.id;
    const orgAcronym = isPlatformTemplate ? "Platform (every organization)" : orgsManagedTable.filter(org => org.id === orgId)[0]?.acronym;
    const storedGeolocationMode = assetTypes[assetTypeRowIndex].geolocationMode;
    const [geolocationMode, setGeolocationMode] = useState(storedGeolocationMode);
    const storedIconSvgString = assetTypes[assetTypeRowIndex].iconSvgString;
    const [iconSvgString, setIconSvgString] = useState(storedIconSvgString);
    const [iconSvgFileLoaded, setIconSvgFileLoaded] = useState(storedIconSvgString !== "");
    const storedIconSvgFileName = assetTypes[assetTypeRowIndex].iconSvgFileName;
    const [iconSvgFileName, setIconSvgFileName] = useState(storedIconSvgFileName);
    const storedMarkerSvgString = assetTypes[assetTypeRowIndex].markerSvgString;
    const [markerSvgString, setMarkerSvgString] = useState(storedMarkerSvgString);
    const [markerSvgFileLoaded, setMarkerSvgFileLoaded] = useState(storedMarkerSvgString !== "");
    const storedMarkerSvgFileName = assetTypes[assetTypeRowIndex].markerSvgFileName;
    const [markerSvgFileName, setMarkerSvgFileName] = useState(storedMarkerSvgFileName);
    const [generateMarker, setGenerateMarker] = useState(false);

    const { openFilePicker: openIconSvgFileSelector, ...iconSvgFileParams } = useFilePicker({
        readAs: 'Text',
        multiple: false,
        accept: '.svg',
    });

    const { openFilePicker: openMarkerSvgFileSelector, ...markerSvgFileParams } = useFilePicker({
        readAs: 'Text',
        multiple: false,
        accept: '.svg',
    });

    useEffect(() => {
        if (
            !iconSvgFileParams.loading &&
            iconSvgFileParams.filesContent.length !== 0 &&
            iconSvgFileParams.plainFiles.length !== 0
        ) {
            setIconSvgFileLoaded(true)
            try {
                const assetSvgString = iconSvgFileParams.filesContent[0].content;
                const newAssetSvgString = cleanSvgString(assetSvgString);
                setIconSvgString(newAssetSvgString);
                const iconSvgFileName = iconSvgFileParams.plainFiles[0].name;
                setIconSvgFileName(iconSvgFileName);
                iconSvgFileParams.clear();
            } catch (error) {
                if (error instanceof Error) {
                    toast.error(`Invalid svg file. ${error.message}`);
                } else {
                    toast.error("Invalid svg file");
                }
                setIconSvgFileLoaded(false);
                setIconSvgFileName("-");
                setIconSvgString("");
                iconSvgFileParams.clear();
            }
        }
    }, [
        iconSvgFileParams.loading,
        iconSvgFileParams.filesContent,
        iconSvgFileParams.plainFiles,
        iconSvgFileParams,
    ])

    useEffect(() => {
        if (
            !markerSvgFileParams.loading &&
            markerSvgFileParams.filesContent.length !== 0 &&
            markerSvgFileParams.plainFiles.length !== 0
        ) {
            setMarkerSvgFileLoaded(true)
            try {
                const markerSvgString = markerSvgFileParams.filesContent[0].content;
                const newMarkerSvgString = cleanSvgString(markerSvgString);
                setMarkerSvgString(newMarkerSvgString);
                const markerSvgFileName = markerSvgFileParams.plainFiles[0].name;
                setMarkerSvgFileName(markerSvgFileName);
                markerSvgFileParams.clear();
            } catch (error) {
                if (error instanceof Error) {
                    toast.error(`Invalid marker svg file. ${error.message}`);
                } else {
                    toast.error("Invalid marker svg file");
                }
                setMarkerSvgFileLoaded(false);
                setMarkerSvgFileName("-");
                setMarkerSvgString("");
                markerSvgFileParams.clear();
            }
        }
    }, [
        markerSvgFileParams.loading,
        markerSvgFileParams.filesContent,
        markerSvgFileParams.plainFiles,
        markerSvgFileParams,
    ])

    useEffect(() => {
        if (
            generateMarker &&
            geolocationMode === "dynamic" &&
            iconSvgFileName !== "-" &&
            iconSvgString !== "" &&
            markerSvgFileName === "-" &&
            markerSvgString === ""
        ) {
            const newMarkerSvgFileName = `marker_${iconSvgFileName}`;
            setMarkerSvgFileName(newMarkerSvgFileName);
            const newMarkerSvgString = generateAssetTypeMarker(iconSvgString);
            setMarkerSvgString(newMarkerSvgString);
            setMarkerSvgFileLoaded(true);
            setGenerateMarker(false);
        }
    }, [
        generateMarker,
        geolocationMode,
        iconSvgFileName,
        iconSvgString,
        markerSvgFileName,
        markerSvgString,
    ]);


    const onSubmit = (values: any, actions: any) => {
        const url = `${protocol}://${domainName}/admin_api/asset_type/${orgId}/id/${assetTypeId}`;
        const config = axiosAuth(accessToken);

        const assetTypeData = {
            type: values.type,
            iconSvgFileName,
            iconSvgString,
            geolocationMode: values.geolocationMode,
            markerSvgFileName,
            markerSvgString,
            assetStateFormat: values.assetStateFormat,
            nature: values.nature,
            // the topics, sensors and devices of its assets (stage G3b)
            structure: values.structure?.trim() ? values.structure : "{}",
            // the assets made with it keep their copy, unless asked (stage G3a)
            applyToExisting: values.applyToExisting === "yes",
            // the template no longer gives a digital twin (stage G3c)
            ...(values.removeTwin === "yes" ? { removeTwin: true } : {}),
        }

        setIsSubmitting(true);
        getAxiosInstance(refreshToken, authDispatch)
            .patch(url, assetTypeData, config)
            .then((response: AxiosResponse<any, any>) => {
                const data = response.data;
                toast.success(data.message);
                const assetTypesOptionToShow = { assetTypesOptionToShow: ASSET_TYPES_OPTIONS.TABLE };
                setIsSubmitting(false);
                setAssetTypesOptionToShow(assetTypesDispatch, assetTypesOptionToShow);
            })
            .catch((error: AxiosError) => {
                axiosErrorHandler(error, authDispatch);
                backToTable();
            })
            .finally(() => {
                refreshAssetTypes();
            })
    }

    // its digital twin (stage G3c): made with "Save as template" in the Assets management page
    const templateTwinText = twinSummaryText(assetTypes[assetTypeRowIndex]);

    const initialAssetTypeData = {
        type: assetTypes[assetTypeRowIndex].type,
        geolocationMode: assetTypes[assetTypeRowIndex].geolocationMode,
        assetStateFormat: JSON.stringify(assetTypes[assetTypeRowIndex].assetStateFormat),
        nature: assetTypes[assetTypeRowIndex].nature ?? "physical",
        applyToExisting: "no",
        removeTwin: "no",
        structure: JSON.stringify(assetTypes[assetTypeRowIndex].structure ?? {}, null, 4),
    }

    const validationSchema = Yup.object().shape({
        type: Yup.string().max(40, "The maximum number of characters allowed is 40").required('Required'),
        assetStateFormat: Yup.string().required('Required'),
        structure: Yup.string().test("structure", "A JSON object: { topicsRef: [...], sensorsRef: [...], devices: [...] }", (value) => {
            if (!value || value.trim() === "") return true;
            try {
                const parsed = JSON.parse(value);
                return !!parsed && typeof parsed === "object" && !Array.isArray(parsed);
            } catch {
                return false;
            }
        }),
    });

    const onGeolocationModeSelectChange = (e: { value: string }, formik: FormikType) => {
        setGeolocationMode(e.value);
        formik.setFieldValue("geolocationMode", e.value);
        if(e.value === "dynamic") setGenerateMarker(true);
    }

    const onCancel = (e: SyntheticEvent) => {
        e.preventDefault();
        backToTable();
    };

    const iconSvgFileButtonHandler = () => {
        if (!iconSvgFileLoaded) {
            selectFile(openIconSvgFileSelector, iconSvgFileParams.clear);
        }
    }

    const clearIconSvgDataFile = () => {
        setIconSvgFileLoaded(false);
        setIconSvgFileName("-");
        setIconSvgString("");
        iconSvgFileParams.clear();
    }

    const markerSvgFileButtonHandler = () => {
        if (!markerSvgFileLoaded) {
            selectFile(openMarkerSvgFileSelector, markerSvgFileParams.clear);
        }
    }

    const clearMarkerSvgDataFile = () => {
        setMarkerSvgFileLoaded(false);
        setMarkerSvgFileName("-");
        setMarkerSvgString("");
        markerSvgFileParams.clear();
    }

    return (
        <>
            <FormTitle isSubmitting={isSubmitting}>Edit asset template</FormTitle>
            <StaticFormContainer>
                <Formik initialValues={initialAssetTypeData} validationSchema={validationSchema} onSubmit={onSubmit} >
                    {
                        formik => (
                            // @ts-ignore
                            <Form>
                                <ControlsContainer>
                                    <FieldContainer>
                                        <label>Org acronym</label>
                                        <div>{orgAcronym}</div>
                                    </FieldContainer>
                                    <FormikControl
                                        control='input'
                                        label='Type'
                                        name='type'
                                        type='text'
                                    />
                                    <FormSection title="Select icon svg file">
                                    <FileSelectionContainer>
                                        <DataFileContainer>
                                            {
                                                iconSvgFileLoaded &&
                                                <SvgIconPreviewContainerDiv>
                                                    <SvgIconPreviewTitle>
                                                        Icon preview
                                                    </SvgIconPreviewTitle>
                                                    <SvgComponentContainerDiv>
                                                        <SvgComponent
                                                            svgString={iconSvgString}
                                                            imgWidth="100"
                                                            imgHeight="100"
                                                            backgroundColor="#202226"
                                                        />
                                                    </SvgComponentContainerDiv>
                                                </SvgIconPreviewContainerDiv>
                                            }
                                            <FieldContainer>
                                                <label>File name</label>
                                                <div>{iconSvgFileName}</div>
                                            </FieldContainer>
                                            <SelectDataFilenButtonContainer >
                                                <FileButton
                                                    type='button'
                                                    onClick={clearIconSvgDataFile}
                                                >
                                                    Clear
                                                </FileButton>
                                                <FileButton
                                                    type='button'
                                                    onClick={() => iconSvgFileButtonHandler()}
                                                >
                                                    Select local file
                                                </FileButton>
                                            </SelectDataFilenButtonContainer>
                                            <FileDrop
                                                accept={'.svg'}
                                                onFiles={(files) => {
                                                    clearIconSvgDataFile();
                                                    void iconSvgFileParams.loadFiles(files);
                                                }}
                                            />
                                        </DataFileContainer>
                                    </FileSelectionContainer>
                                    </FormSection>
                                    <FormikControl
                                        control='select'
                                        label='Geolocation mode'
                                        name='geolocationMode'
                                        options={geolocationModeOptions}
                                        type='text'
                                        onChange={(e) => onGeolocationModeSelectChange(e, formik)}
                                    />
                                    {
                                        geolocationMode === "dynamic" &&
                                        <>
                                            <FormSection title="Select marker svg file">
                                            <FileSelectionContainer>
                                                <DataFileContainer>
                                                    {
                                                        markerSvgFileLoaded &&
                                                        <SvgIconPreviewContainerDiv>
                                                            <SvgIconPreviewTitle>
                                                                Marker preview
                                                            </SvgIconPreviewTitle>
                                                            <SvgComponentContainerDiv>
                                                                <SvgComponent
                                                                    svgString={markerSvgString}
                                                                    imgWidth="100"
                                                                    imgHeight="100"
                                                                    backgroundColor="#2A81CB"
                                                                    plate={false}
                                                                />
                                                            </SvgComponentContainerDiv>
                                                        </SvgIconPreviewContainerDiv>
                                                    }
                                                    <FieldContainer>
                                                        <label>File name</label>
                                                        <div>{markerSvgFileName}</div>
                                                    </FieldContainer>
                                                    <SelectDataFilenButtonContainer >
                                                        <FileButton
                                                            type='button'
                                                            onClick={clearMarkerSvgDataFile}
                                                        >
                                                            Clear
                                                        </FileButton>
                                                        <FileButton
                                                            type='button'
                                                            onClick={() => markerSvgFileButtonHandler()}
                                                        >
                                                            Select local file
                                                        </FileButton>
                                                    </SelectDataFilenButtonContainer>
                                                    <FileDrop
                                                        accept={'.svg'}
                                                        onFiles={(files) => {
                                                            clearMarkerSvgDataFile();
                                                            void markerSvgFileParams.loadFiles(files);
                                                        }}
                                                    />
                                                </DataFileContainer>
                                            </FileSelectionContainer>
                                            </FormSection>
                                        </>
                                    }
                                    <FormikControl
                                        control='textarea'
                                        label='Asset state json format'
                                        name='assetStateFormat'
                                        textAreaSize='Small'
                                    />
                                    <FormikControl
                                        control='textarea'
                                        label='Structure of its assets (topics, sensors and devices, JSON)'
                                        name='structure'
                                        textAreaSize='Small'
                                    />
                                    <FormikControl
                                        control='select'
                                        label='Nature of its new assets'
                                        name='nature'
                                        options={NATURE_OPTIONS}
                                        type='text'
                                    />
                                    <FormikControl
                                        control='select'
                                        label='Copy the changes to the assets made with it?'
                                        name='applyToExisting'
                                        options={APPLY_TO_EXISTING_OPTIONS}
                                        type='text'
                                    />
                                    {templateTwinText &&
                                        <FormikControl
                                            control='select'
                                            label={`Digital twin of its assets: ${templateTwinText}`}
                                            name='removeTwin'
                                            options={REMOVE_TWIN_OPTIONS}
                                            type='text'
                                        />
                                    }
                                    <DetailsSection
                                        details={[
                                            { label: "Id", value: assetTypeId },
                                            { label: "Template uid", value: assetTypes[assetTypeRowIndex].assetTypeUid, copy: true },
                                            { label: "Organization id", value: isPlatformTemplate ? "Every organization" : orgId },
                                        ]}
                                    />
                                </ControlsContainer>
                                <FormButtonsProps onCancel={onCancel} isValid={formik.isValid} isSubmitting={formik.isSubmitting} />
                            </Form>
                        )
                    }
                </Formik>
            </StaticFormContainer>
        </>
    )
}

export default EditAssetType;