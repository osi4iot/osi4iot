// The settings of the digital twin of an asset in the side panel of the asset graph (stage G4b): the form of the
// digital twins page (EditDigitalTwin), with its own provider; when it goes back to its table, the panel closes.
import { FC, useEffect, useRef } from "react";
import {
    DigitalTwinsProvider,
    setDigitalTwinIdToEdit,
    setDigitalTwinRowIndexToEdit,
    setDigitalTwinsOptionToShow,
    useDigitalTwinsDispatch,
    useDigitalTwinsOptionToShow,
} from "../../../contexts/digitalTwinsOptions";
import { reloadTable, useTable } from "../../../state";
import { DIGITAL_TWINS_OPTIONS } from "../Utils/platformAssistantOptions";
import EditDigitalTwin from "./EditDigitalTwin";

const Inner: FC<{ digitalTwinId: number; onClose: () => void }> = ({ digitalTwinId, onClose }) => {
    const dispatch = useDigitalTwinsDispatch();
    const option = useDigitalTwinsOptionToShow();
    const digitalTwins = useTable("digitalTwins");
    const rowIndex = digitalTwins.findIndex((dt) => dt.id === digitalTwinId);
    const opened = useRef(false);
    useEffect(() => {
        if (rowIndex < 0) return;
        setDigitalTwinIdToEdit(dispatch, { digitalTwinIdToEdit: digitalTwinId });
        setDigitalTwinRowIndexToEdit(dispatch, { digitalTwinRowIndexToEdit: rowIndex });
        setDigitalTwinsOptionToShow(dispatch, { digitalTwinsOptionToShow: DIGITAL_TWINS_OPTIONS.EDIT_DIGITAL_TWIN });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [rowIndex >= 0, digitalTwinId]);
    useEffect(() => {
        if (option === DIGITAL_TWINS_OPTIONS.EDIT_DIGITAL_TWIN) opened.current = true;
        else if (opened.current) onClose();
    }, [option, onClose]);
    if (rowIndex < 0) return <p>Loading its digital twin…</p>;
    if (option !== DIGITAL_TWINS_OPTIONS.EDIT_DIGITAL_TWIN) return null;
    return <EditDigitalTwin digitalTwins={digitalTwins} backToTable={onClose} refreshDigitalTwins={() => reloadTable("digitalTwins")} />;
};

const GraphTwinSettings: FC<{ digitalTwinId: number; onClose: () => void }> = (props) => (
    <DigitalTwinsProvider>
        <Inner {...props} />
    </DigitalTwinsProvider>
);

export default GraphTwinSettings;
