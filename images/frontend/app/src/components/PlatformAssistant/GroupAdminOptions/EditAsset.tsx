import { FC, useState, SyntheticEvent, useEffect } from 'react';
import { isControlRoomAssetType, isVirtualAsset } from './ControlRoomButton';
import styled from "styled-components";
import { Formik, Form, FormikProps } from 'formik';
import * as Yup from 'yup';
import { axiosAuth, convertArrayToOptions, getDomainName, getProtocol } from "../../../tools/tools";
import { useAuthDispatch, useAuthState } from "../../../contexts/authContext";
import { toast } from "react-toastify";
import FormikControl from "../../Tools/FormikControl";
import FormButtonsProps from "../../Tools/FormButtons";
import FormTitle from "../../Tools/FormTitle";
import { useAssetsDispatch, useAssetIdToEdit, useAssetRowIndexToEdit, setAssetsOptionToShow, useAssetInputData } from '../../../contexts/assetsOptions';
import { ASSETS_OPTIONS, ASSETS_PREVIOUS_OPTIONS } from '../Utils/platformAssistantOptions';
import { IAsset, NATURE_OPTIONS } from '../TableColumns/assetsColumns';
import { IAssetInputData } from '../../../contexts/assetsOptions/interfaces';
import {
    setAssetBuildingId,
    setAssetGroupId,
    setAssetInputData,
    setAssetsPreviousOption
} from '../../../contexts/assetsOptions/assetsAction';
import { IOrgOfGroupsManaged } from '../TableColumns/orgsOfGroupsManagedColumns';
import { getAxiosInstance } from '../../../tools/axiosIntance';
import axiosErrorHandler from '../../../tools/axiosErrorHandler';
import { IGroupManaged } from '../TableColumns/groupsManagedColumns';
import { IAssetType, isTemplateOfOrg } from '../TableColumns/assetTypesColumns';
import SvgComponent from '../../Tools/SvgComponent';
import { AxiosResponse, AxiosError } from 'axios';
import { ControlsContainer, DraggableFormContainer, FormSection } from "../../Tools/FormTools";
import ComputedTopics from "./ComputedTopics";
import AssetStateHistory from "./AssetStateHistory";

export const FieldContainer = styled.div`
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
    }
`;

const AssetLocationContainer = styled.div`
    border: 2px solid #2c3235;
    border-radius: 10px;
    padding: 10px;
    width: 100%;
    margin-bottom: 15px;
`;

const SelectAssetLocationButtonContainer = styled.div`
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
    margin: 5px 0 20px 0;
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

const assetInitInputFormData = {
    orgAcronym: "",
    orgId: 0,
    groupAcronym: "",
    groupId: 0,
    description: "",
    assetType: "Generic",
    assetUid: "",
    iconRadio: 1.0,
    iconSizeFactor: 1.0,
    longitude: 0,
    latitude: 0,
    iconSvgString: ""
}

const NatureNote = styled.div`
    font-size: 12px;
    color: #f0b44c;
    margin: -6px 0 10px;
    max-width: 420px;
`;

const domainName = getDomainName();
const protocol = getProtocol();

type FormikType = FormikProps<IAssetInputData & { nature: "physical" | "conceptual" }>

interface EditAssetProps {
    orgsOfGroupManaged: IOrgOfGroupsManaged[];
    groupsManaged: IGroupManaged[];
    assetTypes: IAssetType[];
    assets: IAsset[];
    backToTable: () => void;
    selectLocationOption: () => void;
    refreshAssets: () => void;
}

const EditAsset: FC<EditAssetProps> = ({
    orgsOfGroupManaged,
    groupsManaged,
    assetTypes,
    assets,
    backToTable,
    selectLocationOption,
    refreshAssets
}) => {
    const [isSubmitting, setIsSubmitting] = useState(false);
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();
    const assetsDispatch = useAssetsDispatch();
    const assetId = useAssetIdToEdit();
    const assetRowIndex = useAssetRowIndexToEdit();
    const storedAssetData = useAssetInputData();
    const editedAsset = assets[assetRowIndex];
    const orgId = storedAssetData.orgId;
    // its template, by id (stage G3a): the asset keeps a copy of it, and it may have been renamed or deleted since
    const ownTemplate = assetTypes.find(item => item.id === editedAsset.assetTypeId && isTemplateOfOrg(item, orgId));
    const initialAssetData = {
        ...storedAssetData,
        assetType: ownTemplate?.type ?? storedAssetData.assetType,
        nature: storedAssetData.nature ?? "physical",
    };
    const groupId = assets[assetRowIndex].groupId;
    const group = groupsManaged.filter(groupManaged => groupManaged.id === groupId)[0];
    const groupAcronym = group.acronym;
    const organization = orgsOfGroupManaged.filter(org => org.id === group.orgId)[0];
    const orgAcronym = organization.acronym;
    // a control room keeps its own type; a real asset cannot take a control room's
    const virtual = isVirtualAsset(assets[assetRowIndex]);
    const assetTypesFiltered = assetTypes.filter(
        item => isTemplateOfOrg(item, orgId) && (virtual ? item.type === initialAssetData.assetType : !isControlRoomAssetType(item.type))
    );
    const assetsTypeArray = assetTypesFiltered.map(item => item.type);
    // without its template, its own copy is kept while another template is not chosen
    if (!ownTemplate && !assetsTypeArray.includes(initialAssetData.assetType)) assetsTypeArray.unshift(initialAssetData.assetType);
    const assetTypeOptions = convertArrayToOptions(assetsTypeArray);
    // the nature (docs/grafo_assets.md §18.5): changed on a root asset (its subassets change with it), never on a
    // subasset nor on a control room
    const subasset = assets[assetRowIndex].parentAssetId != null;
    const savedNature = assets[assetRowIndex].nature ?? "physical";
    const [iconSvgString, setIconSvgString] = useState(editedAsset.iconSvgString ?? ownTemplate?.iconSvgString ?? "");

    useEffect(() => {
        const assetsPreviousOption = { assetsPreviousOption: ASSETS_PREVIOUS_OPTIONS.EDIT_ASSET };
        setAssetsPreviousOption(assetsDispatch, assetsPreviousOption)
    }, [assetsDispatch])

    const onSubmit = (values: any, actions: any) => {
        const url = `${protocol}://${domainName}/admin_api/asset/${groupId}/id/${assetId}`;
        const config = axiosAuth(accessToken);
        setIsSubmitting(true);

        if (typeof (values as any).longitude === 'string') {
            (values as any).longitude = parseFloat((values as any).longitude);
        }
        if (typeof (values as any).latitude === 'string') {
            (values as any).latitude = parseFloat((values as any).latitude);
        }

        if (typeof (values as any).iconRadio === 'string') {
            (values as any).iconRadio = parseFloat((values as any).iconRadio);
        }

        if (typeof (values as any).iconSizeFactor === 'string') {
            (values as any).iconSizeFactor = parseFloat((values as any).iconSizeFactor);
        }

        // the template chosen; the same one (or none, if it was deleted) keeps the asset's copy
        const assetTypeId = assetTypesFiltered.find(item => item.type === values.assetType)?.id ?? ownTemplate?.id ?? null;

        const conceptual = values.nature === "conceptual";
        const assetEditData = {
            description: values.description,
            assetTypeId,
            iconRadio: values.iconRadio,
            iconSizeFactor: values.iconSizeFactor,
            longitude: conceptual ? 0 : values.longitude,
            latitude: conceptual ? 0 : values.latitude,
            ...(virtual || subasset ? {} : { nature: values.nature }),
        }

        getAxiosInstance(refreshToken, authDispatch)
            .patch(url, assetEditData, config)
            .then((response: AxiosResponse<any, any>) => {
                const data = response.data;
                toast.success(data.message);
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
            })
    }

    const validationSchema = Yup.object().shape({
        description: Yup.string().max(190, "The maximum number of characters allowed is 190").required('Required'),
        assetType: Yup.string().required('Required'),
        longitude: Yup.number().moreThan(-180, "The minimum value of longitude is -180").lessThan(180, "The maximum value of longitude is 180").required('Required'),
        latitude: Yup.number().moreThan(-90, "The minimum value of latitude is -90").lessThan(90, "The maximum value of latitude is 90").required('Required'),
        iconRadio: Yup.number().min(0.2, "The minimum value of the icon ratio is 0.2m").max(2, "The maximum value of the icon ratio is 2m").required('Required'),
        iconSizeFactor: Yup.number().min(0.1, "The minimum value of the icon size factor is 0.1").max(2, "The maximum value of the icon size factor is 2").required('Required'),
    });

    const onCancel = (e: SyntheticEvent) => {
        e.preventDefault();
        const assetInputFormData = { assetInputFormData: assetInitInputFormData };
        setAssetInputData(assetsDispatch, assetInputFormData);
        backToTable();
    };

    const selectLocation = (assetInputData: IAssetInputData) => {
        const groupId = assets[assetRowIndex].groupId;
        const group = groupsManaged.filter(group => group.id === groupId)[0];
        if (group.featureIndex === 0) {
            const warningMessage = "The group containing the asset does not have a defined space."
            toast.warning(warningMessage);
        } else {
            assetInputData.iconRadio = parseFloat(assetInputData.iconRadio as unknown as string);
            assetInputData = { ...assetInputData, iconSvgString }
            const orgId = assets[assetRowIndex].orgId;
            const assetInputFormData = { assetInputFormData: assetInputData };
            setAssetInputData(assetsDispatch, assetInputFormData);
            const buildingId = orgsOfGroupManaged.filter(org => org.id === orgId)[0].buildingId;
            const assetBuildingId = { assetBuildingId: buildingId };
            setAssetBuildingId(assetsDispatch, assetBuildingId);
            const assetGroupId = { assetGroupId: groupId };
            setAssetGroupId(assetsDispatch, assetGroupId);
            selectLocationOption();
        }
    }

    const handleChangeAssetType = (e: { value: string }, formik: FormikType) => {
        const assetType = e.value;
        const template = assetTypesFiltered.find(item => item.type === assetType);
        setIconSvgString(template ? template.iconSvgString : editedAsset.iconSvgString ?? "");
        formik.setFieldValue("assetType", assetType);
    }

    return (
        <>
            <FormTitle isSubmitting={isSubmitting} >Edit asset</FormTitle>
            <DraggableFormContainer>
                <Formik initialValues={initialAssetData} validationSchema={validationSchema} onSubmit={onSubmit} >
                    {
                        formik => (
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
                                    <FormikControl
                                        control='input'
                                        label='Description'
                                        name='description'
                                        type='text'
                                    />
                                    <FormikControl
                                        control='select'
                                        label='Type'
                                        name="assetType"
                                        options={assetTypeOptions}
                                        type='text'
                                        onChange={(e) => handleChangeAssetType(e, formik)}
                                    />
                                    {
                                        iconSvgString !== "" &&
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
                                    {!virtual && (subasset ? (
                                        <FieldContainer>
                                            <label>Nature</label>
                                            <div>{savedNature === "conceptual" ? "Conceptual" : "Physical"} (that of its root asset)</div>
                                        </FieldContainer>
                                    ) : (
                                        <>
                                            <FormikControl
                                                control='select'
                                                label='Nature'
                                                name='nature'
                                                options={NATURE_OPTIONS}
                                                type='text'
                                            />
                                            {formik.values.nature !== savedNature && (
                                                <NatureNote>
                                                    {formik.values.nature === "conceptual"
                                                        ? "Conceptual: the asset and its subassets lose their position and leave the maps. It must have no geolocation sensors nor the route of its fleet on."
                                                        : "Physical: give its position; its subassets start at it."}
                                                </NatureNote>
                                            )}
                                        </>
                                    ))}
                                    <FormSection title={formik.values.nature === "conceptual" ? "Icon size" : "Asset location and icon size"}>
                                    <AssetLocationContainer>
                                        {formik.values.nature !== "conceptual" && (
                                            <>
                                                <FormikControl
                                                    control='input'
                                                    label='Longitude'
                                                    name='longitude'
                                                    type='text'
                                                />
                                                <FormikControl
                                                    control='input'
                                                    label='Latitude'
                                                    name='latitude'
                                                    type='text'
                                                />
                                            </>
                                        )}
                                        <FormikControl
                                            control='input'
                                            label='Icon radio (m)'
                                            name='iconRadio'
                                            type='text'
                                        />
                                        <FormikControl
                                            control='input'
                                            label='Icon size factor'
                                            name='iconSizeFactor'
                                            type='text'
                                        />
                                        {formik.values.nature !== "conceptual" && (
                                            <SelectAssetLocationButtonContainer >
                                                <SelectLocationButton type='button' onClick={() => selectLocation(formik.values)}>
                                                    Select location
                                                </SelectLocationButton>
                                            </SelectAssetLocationButtonContainer>
                                        )}
                                    </AssetLocationContainer>
                                    </FormSection>
                                    <FormSection title="Topics for computed sensors">
                                        <ComputedTopics groupId={groupId} assetId={assetId} />
                                    </FormSection>
                                    <FormSection title="State history">
                                        <AssetStateHistory groupId={groupId} assetId={assetId} subasset={subasset} conceptual={savedNature === "conceptual"} />
                                    </FormSection>
                                </ControlsContainer>
                                <FormButtonsProps onCancel={onCancel} isValid={formik.isValid} isSubmitting={formik.isSubmitting} />
                            </Form>
                        )
                    }
                </Formik>
            </DraggableFormContainer>
        </>
    )
}

export default EditAsset;