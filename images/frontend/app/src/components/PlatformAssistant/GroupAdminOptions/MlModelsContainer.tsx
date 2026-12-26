import React, { FC, useCallback, useMemo } from 'react'
import { BrainCircuit, Users } from "lucide-react";
import CardList, { CardSort, CardView } from "../Utils/CardList";
import { byText, CARD_COLORS, newestFirst, optionFilter } from "../Utils/cardModel";
import { ML_MODELS_OPTIONS } from '../Utils/platformAssistantOptions';
import { DeleteMlModelModal, EditMlModel as EditModelButton, IMlModel } from '../TableColumns/mlModelsColumns';
import { setMlModelsOptionToShow, useMlModelsDispatch, useMlModelsOptionToShow } from '../../../contexts/mlModelsOptions';
import CreateMlModel from './CreateMlModel';
import EditMlModel from './EditMlModel';
import { IOrgOfGroupsManaged } from '../TableColumns/orgsOfGroupsManagedColumns';
import { IGroupManaged } from '../TableColumns/groupsManagedColumns';

const SORTS: CardSort<IMlModel>[] = [{ label: "By description", compare: byText((m) => m.description) }, newestFirst()];

interface MlModelsContainerProps {
    orgsOfGroupManaged: IOrgOfGroupsManaged[];
    groupsManaged: IGroupManaged[];
    mlModels: IMlModel[];
    refreshMlModels: () => void;
}

const MlModelsContainer: FC<MlModelsContainerProps> = ({
    orgsOfGroupManaged,
    groupsManaged,
    mlModels,
    refreshMlModels
}) => {
    const mlModelsDispatch = useMlModelsDispatch();
    const mlModelsOptionToShow = useMlModelsOptionToShow();

    const showhMlModelsTableOption = () => {
        setMlModelsOptionToShow(mlModelsDispatch, { mlModelsOptionToShow: ML_MODELS_OPTIONS.TABLE });
    }

    const groupNames = useMemo(() => new Map(groupsManaged.map((g) => [Number(g.id), g.name])), [groupsManaged]);
    const filters = useMemo(
        () => optionFilter("Group", "All the groups", mlModels, (m) => m.groupId, (m) => groupNames.get(Number(m.groupId)) ?? `Group ${m.groupId}`),
        [mlModels, groupNames],
    );
    const card = useCallback(
        (m: IMlModel, index: number): CardView => ({
            title: m.description || m.mlModelUid,
            subtitle: m.mlModelUid,
            icon: <BrainCircuit size={22} />,
            color: CARD_COLORS.violet,
            lines: [{ icon: <Users size={14} />, text: groupNames.get(Number(m.groupId)) }],
            actions: (
                <>
                    <EditModelButton mlModelId={m.id} rowIndex={index} />
                    <DeleteMlModelModal mlModelId={m.id} groupId={m.groupId} rowIndex={index} refreshMlModels={refreshMlModels} />
                </>
            ),
        }),
        [groupNames, refreshMlModels],
    );

    return (
        <>
            {
                mlModelsOptionToShow === ML_MODELS_OPTIONS.CREATE_ML_MODEL &&
                <CreateMlModel
                    orgsOfGroupManaged={orgsOfGroupManaged}
                    groupsManaged={groupsManaged}
                    backToTable={showhMlModelsTableOption}
                    refreshMlModels={refreshMlModels}
                />
            }
            {mlModelsOptionToShow === ML_MODELS_OPTIONS.EDIT_ML_MODEL &&
                <EditMlModel
                    mlModels={mlModels}
                    backToTable={showhMlModelsTableOption} refreshMlModels={refreshMlModels}
                />}
            {mlModelsOptionToShow === ML_MODELS_OPTIONS.TABLE &&
                <CardList
                    title="ML models"
                    items={mlModels}
                    keyOf={(m) => m.id}
                    card={card}
                    sorts={SORTS}
                    filters={filters}
                    itemName="ML model"
                    reload={refreshMlModels}
                    onCreate={() => setMlModelsOptionToShow(mlModelsDispatch, { mlModelsOptionToShow: ML_MODELS_OPTIONS.CREATE_ML_MODEL })}
                />
            }
        </>
    )
}

export default MlModelsContainer;