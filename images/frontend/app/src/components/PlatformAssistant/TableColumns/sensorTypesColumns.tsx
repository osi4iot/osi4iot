import { FC, useState, useEffect } from 'react';
import { toast } from 'react-toastify';
import { axiosAuth, getDomainName, getProtocol } from '../../../tools/tools';
import { useAuthState, useAuthDispatch } from '../../../contexts/authContext';
import EditIcon from '../Utils/EditIcon';
import DeleteIcon from '../Utils/DeleteIcon';
import DeleteModal from '../../Tools/DeleteModal';
import { getAxiosInstance } from '../../../tools/axiosIntance';
import axiosErrorHandler from '../../../tools/axiosErrorHandler';
import { SENSOR_TYPES_OPTIONS } from '../Utils/platformAssistantOptions';
import {
    setSensorTypeIdToEdit,
    setSensorTypeRowIndexToEdit,
    setSensorTypesOptionToShow,
    useSensorTypesDispatch
} from '../../../contexts/sensorTypesOptions';
import { AxiosResponse, AxiosError } from 'axios';
import { Measurements } from "../../../tools/measurements";

export interface ISensorType {
	id: number;
	orgId: number;
	sensorTypeUid: string;
	type: string;
	iconSvgFileName: string;
	iconSvgString: string;
    isPredefined: boolean;
    isPredefinedString: string;
	defaultMeasurements: Measurements;
	// obsolete since the sensors have no dashboards (G2c)
	dashboardRefreshString?: string;
	dashboardTimeWindow?: string;   
}

interface DeleteSensorTypeModalProps {
    rowIndex: number;
    orgId: number;
    sensorTypeId: number;
    refreshSensorTypes: () => void;
}

const domainName = getDomainName();
const protocol = getProtocol();

export const DeleteSensorTypeModal: FC<DeleteSensorTypeModalProps> = ({ rowIndex, orgId, sensorTypeId, refreshSensorTypes }) => {
    const [isSensorTypeDeleted, setIsSensorTypeDeleted] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const title = "DELETE SENSOR TYPE";
    const question = "Are you sure to delete this sensor template? The sensors made with it keep what they copied.";
    const consequences = "Icon and marker svg data are going to be lost.";
    const { accessToken, refreshToken } = useAuthState();
    const authDispatch = useAuthDispatch();

    const showLoader = () => {
        setIsSubmitting(true);
    }

    useEffect(() => {
        if (isSensorTypeDeleted) {
            refreshSensorTypes();
        }
    }, [isSensorTypeDeleted, refreshSensorTypes]);

    const action = (hideModal: () => void) => {
        const url = `${protocol}://${domainName}/admin_api/sensor_type/${orgId}/id/${sensorTypeId}`;
        const config = axiosAuth(accessToken);
        getAxiosInstance(refreshToken, authDispatch)
            .delete(url, config)
            .then((response: AxiosResponse<any, any>) => {
                setIsSensorTypeDeleted(true);
                setIsSubmitting(false);
                const data = response.data;
                toast.success(data.message);
                hideModal();

            })
            .catch((error: AxiosError) => {
                axiosErrorHandler(error, authDispatch);
                setIsSubmitting(false);
                hideModal();
            })
    }

    const [showModal] = DeleteModal(title, question, consequences, action, isSubmitting, showLoader);

    return (
        <DeleteIcon action={showModal} rowIndex={rowIndex} />
    )
}

interface EditSensorTypeProps {
    rowIndex: number;
    sensorTypeId: number;
}

export const EditSensorType: FC<EditSensorTypeProps> = ({ rowIndex, sensorTypeId }) => {
    const sensorTypesDispatch = useSensorTypesDispatch()

    const handleClick = () => {
        const sensorTypeIdToEdit = { sensorTypeIdToEdit: sensorTypeId };
        setSensorTypeIdToEdit(sensorTypesDispatch, sensorTypeIdToEdit);


        const sensorTypeRowIndexToEdit = { sensorTypeRowIndexToEdit: rowIndex };
        setSensorTypeRowIndexToEdit(sensorTypesDispatch, sensorTypeRowIndexToEdit);

        const sensorTypesOptionToShow = { sensorTypesOptionToShow: SENSOR_TYPES_OPTIONS.EDIT_SENSOR_TYPE };
        setSensorTypesOptionToShow(sensorTypesDispatch, sensorTypesOptionToShow);
    };


    return (
        <span onClick={handleClick}>
            <EditIcon rowIndex={rowIndex} />
        </span>
    )
}
