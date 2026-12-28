import { Measurements } from "../../../tools/measurements";

export interface ISensor {
    id: Id;
    orgId: Id;
    groupId: Id;
    assetId: Id;
    sensorUid: string;
    sensorRef: string;
    // copied from its template (stage G3a); the template may have been deleted (null)
    sensorType: string;
    iconSvgString?: string;
    topicId: Id;
    topicUid: string;
    topicRef: string;
    description: string;
    measurements: Measurements;
}
