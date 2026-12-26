import { Measurements } from "../../../tools/measurements";

export interface ISensor {
    id: number;
    orgId: number;
    groupId: number;
    assetId: number;
    sensorUid: string;
    sensorRef: string;
    // copied from its template (stage G3a); the template may have been deleted (null)
    sensorType: string;
    sensorTypeId: number | null;
    iconSvgString?: string;
    topicId: number;
    topicUid: string;
    topicRef: string;
    description: string;
    measurements: Measurements;
}
