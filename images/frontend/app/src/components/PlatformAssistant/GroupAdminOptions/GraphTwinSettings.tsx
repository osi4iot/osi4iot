// The settings of the digital twin of an asset in the side panel of the asset graph (stage G4b).
import { FC } from "react";
import { useTable } from "../../../state";
import EditDigitalTwin from "./EditDigitalTwin";

const GraphTwinSettings: FC<{ digitalTwinId: number; onClose: () => void }> = ({ digitalTwinId, onClose }) => {
    const digitalTwin = useTable("digitalTwins").find((dt) => dt.id === digitalTwinId);
    if (!digitalTwin) return <p>Loading its digital twin…</p>;
    return <EditDigitalTwin key={digitalTwinId} digitalTwin={digitalTwin} onClose={onClose} />;
};

export default GraphTwinSettings;
