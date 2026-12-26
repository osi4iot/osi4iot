import React, { FC, useCallback, useMemo } from 'react';
import { useTable } from "../../../state";
import { Gauge, Landmark } from "lucide-react";
import CardList, { CardSort, CardView } from "../Utils/CardList";
import { byText, CARD_COLORS, newestFirst, optionFilter } from "../Utils/cardModel";
import { iconImage } from "../GroupAdminOptions/iconLibrary";
import { SENSOR_TYPES_OPTIONS } from '../Utils/platformAssistantOptions';
import { DeleteSensorTypeModal, EditSensorType as EditTemplateButton, ISensorType } from '../TableColumns/sensorTypesColumns';
import {
    setSensorTypesOptionToShow,
    useSensorTypesDispatch,
    useSensorTypesOptionToShow
} from '../../../contexts/sensorTypesOptions';
import CreateSensorType from './CreateSensorType';
import EditSensorType from './EditSensorType';

const SORTS: CardSort<ISensorType>[] = [{ label: "By name", compare: byText((t) => t.type) }, newestFirst()];
const searchText = (t: ISensorType) => [t.sensorTypeUid];

interface SensorTypesContainerProps {
    sensorTypes: ISensorType[];
    refreshSensorTypes: () => void;
}

const SensorTypesContainer: FC<SensorTypesContainerProps> = ({
    sensorTypes,
    refreshSensorTypes
}) => {
    const sensorTypesDispatch = useSensorTypesDispatch();
    const sensorTypesOptionToShow = useSensorTypesOptionToShow();
    const orgsManagedTable = useTable("orgsManaged");

    const showSensorTypesTableOption = useCallback(() => {
        setSensorTypesOptionToShow(sensorTypesDispatch, { sensorTypesOptionToShow: SENSOR_TYPES_OPTIONS.TABLE });
    }, [sensorTypesDispatch]);

    const orgNames = useMemo(() => new Map(orgsManagedTable.map((o) => [Number(o.id), o.name])), [orgsManagedTable]);
    const filters = useMemo(
        () => [
            ...optionFilter("Organization", "All the organizations", sensorTypes, (t) => t.orgId, (t) => orgNames.get(Number(t.orgId)) ?? `Organization ${t.orgId}`),
            ...optionFilter("Origin", "Predefined and own", sensorTypes, (t) => (t.isPredefined ? "Predefined" : "Own")),
        ],
        [sensorTypes, orgNames],
    );
    const card = useCallback(
        (t: ISensorType, index: number): CardView => ({
            title: t.type,
            icon: t.iconSvgString ? <img src={iconImage(t.iconSvgString)} alt="" /> : <Gauge size={22} />,
            color: CARD_COLORS.amber,
            lines: [{ icon: <Landmark size={14} />, text: orgNames.get(Number(t.orgId)) }],
            tags: t.isPredefined ? [{ label: "Predefined", color: CARD_COLORS.grey }] : [],
            actions: (
                <>
                    <EditTemplateButton sensorTypeId={t.id} rowIndex={index} />
                    <DeleteSensorTypeModal sensorTypeId={t.id} orgId={t.orgId} rowIndex={index} refreshSensorTypes={refreshSensorTypes} />
                </>
            ),
        }),
        [orgNames, refreshSensorTypes],
    );

    return (
        <>

            {sensorTypesOptionToShow === SENSOR_TYPES_OPTIONS.CREATE_SENSOR_TYPE &&
                <CreateSensorType
                orgsManagedTable={orgsManagedTable}
                    backToTable={showSensorTypesTableOption}
                    refreshSensorTypes={refreshSensorTypes}
                />
            }
            {sensorTypesOptionToShow === SENSOR_TYPES_OPTIONS.EDIT_SENSOR_TYPE &&
                <EditSensorType
                sensorTypes={sensorTypes}
                orgsManagedTable={orgsManagedTable}
                    backToTable={showSensorTypesTableOption}
                    refreshSensorTypes={refreshSensorTypes}
                />
            }
            {sensorTypesOptionToShow === SENSOR_TYPES_OPTIONS.TABLE &&
                <CardList
                    title="Sensor templates"
                    items={sensorTypes}
                    keyOf={(t) => t.id}
                    card={card}
                    searchText={searchText}
                    sorts={SORTS}
                    filters={filters}
                    itemName="sensor template"
                    reload={refreshSensorTypes}
                    onCreate={() =>
                        setSensorTypesOptionToShow(sensorTypesDispatch, { sensorTypesOptionToShow: SENSOR_TYPES_OPTIONS.CREATE_SENSOR_TYPE })
                    }
                />
            }
        </>
    )
}

export default SensorTypesContainer;
