import { describe, expect, it } from "vitest";
import { distinctAcronyms, distinctGroupsOfTopics } from "./distinctAcronyms";

describe("the acronyms of the forms", () => {
    it("are left as they are when none is repeated", () => {
        const items = [{ id: "1", acronym: "A" }, { id: "2", acronym: "B" }];
        expect(distinctAcronyms(items)).toBe(items);
    });
    it("have the name behind when two accounts have the same one, and the id if the name is the same too", () => {
        const of = (names: string[]) => distinctAcronyms(names.map((name, i) => ({ id: `${i + 1}`, acronym: "P", name }))).map((x) => x.acronym);
        expect(of(["Plant 1", "Plant 2"])).toEqual(["P (Plant 1)", "P (Plant 2)"]);
        expect(of(["Plant", "Plant"])).toEqual(["P (#1)", "P (#2)"]);
    });
    it("tell apart the groups of the topics, once for each group", () => {
        const topic = (groupUid: string, orgAcronym: string) => ({ groupUid, orgAcronym, groupAcronym: "G" });
        expect(distinctGroupsOfTopics([topic("a", "O1"), topic("a", "O1"), topic("b", "O2")]).map((t) => t.groupAcronym)).toEqual(["G (O1)", "G (O1)", "G (O2)"]);
        expect(distinctGroupsOfTopics([topic("a", "O1"), topic("a", "O1")])[0].groupAcronym).toBe("G");
    });
});
