// The acronyms of organizations and groups are of their account: who is of several accounts may see the same one twice. The
// forms that choose by acronym take their lists from here, where each one is different: "PLANT (Plant of Acme)".
interface WithAcronym {
    id: number | string;
    acronym: string;
    name?: string;
}

const repeatedIn = (texts: string[]): Set<string> => new Set(texts.filter((text, i) => texts.indexOf(text) !== i));

export const distinctAcronyms = <T extends WithAcronym>(items: T[]): T[] => {
    const repeated = repeatedIn(items.map((item) => item.acronym));
    if (!repeated.size) return items;
    const named = items.map((item) => (repeated.has(item.acronym) ? { ...item, acronym: `${item.acronym} (${item.name || `#${item.id}`})` } : item));
    const still = repeatedIn(named.map((item) => item.acronym));
    return named.map((item, i) => (still.has(item.acronym) ? { ...item, acronym: `${items[i].acronym} (#${item.id})` } : item));
};

// The same for the topics of the mobile phone, which only bring the acronym of their group
export const distinctGroupsOfTopics = <T extends { groupUid: string; groupAcronym: string; orgAcronym: string }>(topics: T[]): T[] => {
    const groups = new Map(topics.map((t) => [t.groupUid, { id: t.groupUid.slice(0, 8), acronym: t.groupAcronym, name: t.orgAcronym }]));
    const acronyms = distinctAcronyms([...groups.values()]);
    const of = new Map([...groups.keys()].map((uid, i) => [uid, acronyms[i].acronym]));
    return topics.map((t) => ({ ...t, groupAcronym: of.get(t.groupUid) ?? t.groupAcronym }));
};
