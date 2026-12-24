import { describe, expect, it } from "vitest";
import { nextSensorRef, ownTopicName } from "./GraphTopicSensorForms";

describe("Asset graph → topic and sensor forms", () => {
    it("proposes the next free sensor reference of the asset", () => {
        expect(nextSensorRef([])).toBe("sensor_1");
        expect(nextSensorRef(["sensor_1", "sensor_3", "speed"])).toBe("sensor_2");
    });

    it("shows a topic's name without the trace of its asset", () => {
        expect(ownTopicName("Mobile video · dev2dtm_2 for Asset_abc123")).toBe("Mobile video");
        expect(ownTopicName("dtm2pdb_1 for Asset_abc123")).toBe("");
        expect(ownTopicName("Battery")).toBe("Battery");
    });
});
