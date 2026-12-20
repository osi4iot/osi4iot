import { describe, expect, it } from "vitest";
import { femJobInputOfFile } from "./femJobsApi";

const file = (text: string, name = "frame_3D.json") => new File([text], name);

describe("a .json loaded as a FEM model", () => {
    it("is the input of a job when it holds the data of a model or a study", async () => {
        expect(await femJobInputOfFile(file('{"analysis":{"type":"static"},"elemType":"FRAME3D","nodes":[[0,0,0]],"problem":"structural"}'))).toMatchObject({
            kind: "viewer",
            body: { model: { elemType: "FRAME3D" } },
        });
        expect(await femJobInputOfFile(file('{"cases":[{},{}]}'))).toMatchObject({ kind: "reduced" });
    });

    it("is left to the results when it holds those of fem.ToViewer, whatever the order of their keys", async () => {
        expect(await femJobInputOfFile(file('{"metadata":{"version":1},"meshResults":[]}'))).toBeNull();
        expect(await femJobInputOfFile(file('{\n  "meshResults": [],\n  "metadata": {}\n}'))).toBeNull();
        expect(await femJobInputOfFile(file('{"other":1,"meshResults":[]}'))).toBeNull();
        expect(await femJobInputOfFile(file("{}", "results.zip"))).toBeNull();
    });

    it("says what is wrong with something else", async () => {
        expect(await femJobInputOfFile(file('{"a":1}'))).toHaveProperty("error");
        expect(await femJobInputOfFile(file("{"))).toHaveProperty("error");
    });
});
