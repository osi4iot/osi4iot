// The measurements of a sensor in the side panel of the asset graph (stage G4c: the Measurements page goes): the table
// of that page, paginated, with its time range, editing and download, opened on this sensor (its own provider).
import { FC } from "react";
import { MeasurementsProvider } from "../../../contexts/measurementsOptions";
import { useTable } from "../../../state";
import MeasurementsContainer from "./MeasurementsContainer";

const GraphSensorMeasurements: FC<{ sensorUid: string; groupId: number; onClose: () => void }> = ({ sensorUid, groupId, onClose }) => {
    const sensors = useTable("sensors");
    const topics = useTable("topics");
    const sensor = sensors.find((s) => s.sensorUid === sensorUid);
    if (!sensor) return <p>Loading the sensor…</p>;
    // this sensor first (the table opens on it), then the others of the group (its sensor selector)
    const ordered = [sensor, ...sensors.filter((s) => s.id !== sensor.id && s.groupId === groupId)];
    return (
        <div>
            <div className="actions" style={{ justifyContent: "space-between", alignItems: "center" }}>
                <h2 style={{ margin: 0 }}>Measurements of {sensor.description || sensor.sensorRef}</h2>
                <button type="button" onClick={onClose}>
                    Close
                </button>
            </div>
            <MeasurementsProvider>
                <MeasurementsContainer key={sensor.id} sensors={ordered} topics={topics} />
            </MeasurementsProvider>
        </div>
    );
};

export default GraphSensorMeasurements;
