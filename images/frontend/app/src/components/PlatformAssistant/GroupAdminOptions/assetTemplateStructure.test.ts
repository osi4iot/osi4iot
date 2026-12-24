import { describe, expect, it } from "vitest";
import {
    hasStructure,
    structureOf,
    structureSummary,
    subtreeSummaryText,
    templateDevices,
    templateFiles,
    twinSummaryOf,
    twinSummaryText,
} from "./assetTemplateStructure";

const template = {
    structure: {
        topicsRef: [{ topicRef: "dev2pdb_1", topicType: "dev2pdb" }, { topicRef: "dtm2dev_1", topicType: "dtm2dev" }],
        sensorsRef: [{ sensorRef: "sensor_1", topicRef: "dev2pdb_1", sensorType: "Thermometer" }],
        devices: [{ name: "PLC", topicsRef: ["dev2pdb_1", "dtm2dev_1"] }, { name: "", topicsRef: [] }],
    },
};

describe("the structure of an asset template (stage G3b)", () => {
    it("reads it as an object or as JSON, and anything else as empty", () => {
        expect(structureOf(template).topicsRef).toHaveLength(2);
        expect(structureOf({ structure: JSON.stringify(template.structure) }).sensorsRef).toHaveLength(1);
        expect(structureOf({ structure: "{bad" })).toEqual({ topicsRef: [], sensorsRef: [], devices: [], folders: [], subassets: [] });
        expect(hasStructure({ structure: {} })).toBe(false);
        expect(hasStructure(template)).toBe(true);
    });

    it("reads its folders and subassets (stage G3e) and says what they are", () => {
        const template = {
            structure: { folders: [{ path: ["Electric"] }], subassets: [{ name: "Taxi 01", folder: ["Electric"] }, { name: "Taxi 02", folder: [] }] },
        };
        expect(structureOf(template).subassets).toEqual([{ name: "Taxi 01", folder: ["Electric"] }, { name: "Taxi 02", folder: [] }]);
        expect(subtreeSummaryText(template)).toBe("1 folder · 2 subassets");
        expect(subtreeSummaryText({ structure: {} })).toBe("");
    });

    it("gives Create asset its files and the devices of the topics it keeps", () => {
        expect(JSON.parse(templateFiles(template).sensorsRef)[0].sensorType).toBe("Thermometer");
        expect(templateDevices(template, [{ topicRef: "dev2pdb_1" }])).toEqual([{ name: "PLC", topicsRef: ["dev2pdb_1"] }]);
        expect(structureSummary(template)).toBe("2 topics · 1 sensor · 2 devices");
        expect(structureSummary({ structure: {} })).toBe("");
    });
});

describe("the digital twin of an asset template (stage G3c)", () => {
    it("summarizes what admin_api says of it, and nothing when it has none", () => {
        const twin = { twinSummary: { files: 14, savedFrom: "abc", savedAt: "", description: "Pump 1", slides: 1 } };
        expect(twinSummaryOf(twin)?.files).toBe(14);
        expect(twinSummaryText(twin)).toBe("Twin of Pump 1 · 1 slide model · 14 files");
        expect(twinSummaryText({ twinSummary: null })).toBe("");
        expect(twinSummaryText(undefined)).toBe("");
    });
});
