import { FC, useState, SyntheticEvent, useEffect } from "react";
import { reloadTable, useTable } from "../../../state";
import styled from "styled-components";
import { Formik, Form } from "formik";
import * as Yup from "yup";
import { useFilePicker } from "../../../tools/useFilePicker";
import FileDrop from "../../Tools/FileDrop";
import { useAuthState, useAuthDispatch } from "../../../contexts/authContext";
import { axiosAuth, getDomainName, getProtocol } from "../../../tools/tools";
import { toast } from "react-toastify";
import FormikControl from "../../Tools/FormikControl";
import FormButtonsProps from "../../Tools/FormButtons";
import DetailsSection from "../Utils/DetailsSection";
import FormTitle from "../../Tools/FormTitle";
import { ML_MODELS_OPTIONS } from "../Utils/platformAssistantOptions";
import Loader from "../../Tools/Loader";
import formatDateString from "../../../tools/formatDate";
import { getAxiosInstance } from "../../../tools/axiosIntance";
import axiosErrorHandler from "../../../tools/axiosErrorHandler";
import { IMlModel } from "../TableColumns/mlModelsColumns";
import {
    setMlModelsOptionToShow,
    useMlModelIdToEdit,
    useMlModelRowIndexToEdit,
    useMlModelsDispatch,
} from "../../../contexts/mlModelsOptions";
import { MlModelFileName } from "./CreateMlModel";
import { AxiosResponse, AxiosError } from "axios";
import { ControlsContainer, FieldContainer, FormSection, StaticFormContainer } from "../../Tools/FormTools";

const DataFileContainer = styled.div`
    border: 2px solid #2c3235;
    border-radius: 10px;
    padding: 10px;
    width: 100%;
    margin-bottom: 20px;
`;

const SelectDataFilesButtonContainer = styled.div`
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

const MlModelField = styled.div`
    margin: 20px 0;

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

        &:focus {
            outline: none;
            box-shadow:
                rgb(20 22 25) 0px 0px 0px 2px,
                rgb(31 96 196) 0px 0px 0px 4px;
        }
    }
`;

const FormatNote = styled.div`
    color: #c9c9c9;
    font-size: 13px;
    margin-bottom: 10px;
`;

// pipelines runs the models with ONNX Runtime (Mlm node): a model is one .onnx file.

const selectFile = (openFileSelector: () => void, clear: () => void) => {
    clear();
    openFileSelector();
};

const domainName = getDomainName();
const protocol = getProtocol();

interface EditMlModelProps {
    mlModels: IMlModel[];
    backToTable: () => void;
    refreshMlModels: () => void;
}

const EditMlModel: FC<EditMlModelProps> = ({ mlModels, backToTable, refreshMlModels }) => {
    const [isSubmitting, setIsSubmitting] = useState(false);
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();
    const mlModelsDispatch = useMlModelsDispatch();
    const mlModelRowIndex = useMlModelRowIndexToEdit();
    const mLModelId = useMlModelIdToEdit();
    const groupId = mlModels[mlModelRowIndex].groupId;
    const groupsManaged = useTable("groupsManaged");
    const group = groupsManaged.filter((groupManaged) => groupManaged.id === groupId)[0];
    const groupAcronym = group.acronym;
    const orgsOfGroupsManaged = useTable("orgsOfGroupsManaged");
    const organization = orgsOfGroupsManaged.filter((org) => org.id === group.orgId)[0];
    const orgAcronym = organization.acronym;
    const [mLModelDataLoading, setMlModelDataLoading] = useState(true);
    const [areMlModelFilesModified, setAreMlModelFilesModified] = useState(false);
    const [onnxLocalFilesLoaded, setOnnxLocalFilesLoaded] = useState(false);
    const [onnxFile, setOnnxFile] = useState<File | null>(null);
    const [onnxFileName, setOnnxFileName] = useState("-");
    const [onnxFileLastModif, setOnnxFileLastModif] = useState("-");

    useEffect(() => {
        const config = axiosAuth(accessToken);
        const urlMlModelFileListBase0 = `${protocol}://${domainName}/admin_api/ml_model_file_list`;
        const urlMlModelFileList = `${urlMlModelFileListBase0}/${groupId}/${mLModelId}`;
        getAxiosInstance(refreshToken, authDispatch)
            .get(urlMlModelFileList, config)
            .then((response: AxiosResponse<any, any>) => {
                const mlModelFilesInfo = response.data;
                for (const fileInfo of mlModelFilesInfo) {
                    const fileName = fileInfo.fileName.split("/")[4] as string;
                    if (fileName.endsWith(".onnx")) {
                        setOnnxFileName(fileName);
                        setOnnxFileLastModif(formatDateString(fileInfo.lastModified));
                    }
                }
                setMlModelDataLoading(false);
                setIsSubmitting(false);
            })
            .catch((error: AxiosError) => {
                axiosErrorHandler(error, authDispatch);
                setMlModelDataLoading(false);
            });
    }, [accessToken, refreshToken, authDispatch, backToTable, groupId, mLModelId]);

    const { openFilePicker: openOnnxFileSelector, ...onnxFileParams } = useFilePicker({
        readAs: "Text",
        multiple: false,
        accept: [".onnx"],
    });

    const clearOnnxDataFile = () => {
        setOnnxLocalFilesLoaded(false);
        setOnnxFile(null);
        setOnnxFileName("-");
        setOnnxFileLastModif("-");
        onnxFileParams.clear();
    };

    const onnxFileButtonHandler = () => {
        if (!onnxLocalFilesLoaded) {
            selectFile(openOnnxFileSelector, onnxFileParams.clear);
        }
    };

    useEffect(() => {
        if (
            !onnxFileParams.loading &&
            onnxFileParams.filesContent.length !== 0 &&
            onnxFileParams.plainFiles.length !== 0
        ) {
            try {
                const files = onnxFileParams.plainFiles;
                const onnxFileName = files[0].name;
                setOnnxFileName(onnxFileName);
                const dateString = formatDateString((files[0] as any).lastModified);
                setOnnxFileLastModif(dateString);
                setOnnxFile(files[0]);
                setOnnxLocalFilesLoaded(true);
                setAreMlModelFilesModified(true);
                onnxFileParams.clear();
            } catch (error) {
                if (error instanceof Error) {
                    toast.error(`Invalid Onnx ML model files: ${error.message}`);
                } else {
                    toast.error("Invalid Onnx ML model files");
                }
                setAreMlModelFilesModified(false);
                setOnnxLocalFilesLoaded(false);
                setOnnxFile(null);
                setOnnxFileName("-");
                setOnnxFileLastModif("-");
                onnxFileParams.clear();
            }
        }
    }, [onnxFileParams.loading, onnxFileParams.plainFiles, onnxFileParams]);

    const onSubmit = async (values: any, actions: any) => {
        const groupId = mlModels[mlModelRowIndex].groupId;
        const updateUrl = `${protocol}://${domainName}/admin_api/ml_model/${groupId}/id/${mLModelId}`;
        const config = axiosAuth(accessToken);
        setIsSubmitting(true);

        try {
            const mlModelData = {
                description: values.description,
                areMlModelFilesModified,
            };
            const response = await getAxiosInstance(refreshToken, authDispatch).patch(updateUrl, mlModelData, config);

            if (response.data) {
                const data = response.data;
                toast.success(data.message);
                const mlModelsOptionToShow = { mlModelsOptionToShow: ML_MODELS_OPTIONS.TABLE };
                setIsSubmitting(false);
                setMlModelsOptionToShow(mlModelsDispatch, mlModelsOptionToShow);
                refreshMlModels();

                reloadTable("topics");
            }
        } catch (error: any) {
            axiosErrorHandler(error, authDispatch);
            backToTable();
        }

        const configMultipart = axiosAuth(accessToken, "multipart/form-data");
        const urlUploadMlModelFileBase0 = `${protocol}://${domainName}/admin_api/ml_model_upload_file`;
        const urlUploadMlModelBase = `${urlUploadMlModelFileBase0}/${groupId}/${mLModelId}`;

        if (areMlModelFilesModified) {
            if (onnxFile) {
                const onnxFileData = new FormData();
                onnxFileData.append("file", onnxFile as File, onnxFileName);
                const urlUploadOnnxFile = `${urlUploadMlModelBase}/${onnxFileName}`;
                getAxiosInstance(refreshToken, authDispatch)
                    .post(urlUploadOnnxFile, onnxFileData, configMultipart)
                    .then((response: AxiosResponse<any, any>) => {
                        toast.success(response.data.message);
                    })
                    .catch((error: AxiosError) => {
                        axiosErrorHandler(error, authDispatch);
                        backToTable();
                    });
            }
        }
    };

    const initialDigitalTwinData = {
        description: mlModels[mlModelRowIndex].description,
    };

    const validationSchema = Yup.object().shape({
        description: Yup.string().required("Required"),
    });

    const onCancel = (e: SyntheticEvent) => {
        e.preventDefault();
        backToTable();
    };

    return (
        <>
            {mLModelDataLoading ? (
                <Loader />
            ) : (
                <>
                    <FormTitle isSubmitting={isSubmitting}>Edit ML model</FormTitle>
                    <StaticFormContainer>
                        <Formik
                            initialValues={initialDigitalTwinData}
                            validationSchema={validationSchema}
                            onSubmit={onSubmit}
                        >
                            {(formik) => {
                                return (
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
                                            <MlModelField>
                                                <label>ML model reference:</label>
                                                <div>{mlModels[mlModelRowIndex].mlModelUid}</div>
                                            </MlModelField>
                                            <FormikControl
                                                control="input"
                                                label="Description"
                                                name="description"
                                                type="text"
                                            />
                                            <FormSection title="ONNX model file (.onnx)">
                                                <FormatNote>
                                                    Models are run with ONNX Runtime. Export models trained with
                                                    TensorFlow/Keras, scikit-learn or PyTorch to ONNX first (tf2onnx,
                                                    skl2onnx, torch.onnx).
                                                </FormatNote>
                                                <DataFileContainer>
                                                    <MlModelFileName>
                                                        <label>Onnx file name:</label>
                                                        <div>{onnxFileName}</div>
                                                    </MlModelFileName>
                                                    <MlModelFileName>
                                                        <label>Onnx file last modification date:</label>
                                                        <div>{onnxFileLastModif}</div>
                                                    </MlModelFileName>
                                                    <SelectDataFilesButtonContainer>
                                                        <FileButton type="button" onClick={clearOnnxDataFile}>
                                                            Clear
                                                        </FileButton>
                                                        <FileButton
                                                            type="button"
                                                            onClick={() => onnxFileButtonHandler()}
                                                        >
                                                            Select local file
                                                        </FileButton>
                                                    </SelectDataFilesButtonContainer>
                                                    <FileDrop
                                                        accept={[".onnx"]}
                                                        onFiles={(files) => {
                                                            clearOnnxDataFile();
                                                            void onnxFileParams.loadFiles(files);
                                                        }}
                                                    />
                                                </DataFileContainer>
                                            </FormSection>
                                            <DetailsSection
                                                details={[
                                                    { label: "Id", value: mLModelId },
                                                    { label: "Group id", value: groupId },
                                                    { label: "Organization id", value: mlModels[mlModelRowIndex].orgId },
                                                ]}
                                            />
                                        </ControlsContainer>
                                        <FormButtonsProps
                                            onCancel={onCancel}
                                            isValid={formik.isValid}
                                            isSubmitting={formik.isSubmitting}
                                        />
                                    </Form>
                                );
                            }}
                        </Formik>
                    </StaticFormContainer>
                </>
            )}
        </>
    );
};

export default EditMlModel;
