// What the cards of several pages share (CardList): their colours, the tags of the services, and the orders.
import { CardFilter, CardSort, CardTag } from "./CardList";

export const CARD_COLORS = {
    blue: "#4f9dff",
    teal: "#3fc6cf",
    green: "#5fc98a",
    amber: "#f0a04b",
    violet: "#b48bf0",
    red: "#f07a8c",
    grey: "#9aa3ad",
};

// The services that are on (those that are off are not said), and the NATS access when it is not the usual one
export const serviceTags = (o: {
    llmEnabled?: boolean;
    gpuUsageEnabled?: boolean;
    ragEnabled?: boolean;
    cfdEnabled?: boolean;
    telegramEnabled?: boolean;
    natsAccessControl?: string | null;
}): CardTag[] => {
    const tags: CardTag[] = [];
    if (o.llmEnabled) tags.push({ label: "LLM", color: CARD_COLORS.violet, title: "Language models enabled" });
    if (o.gpuUsageEnabled) tags.push({ label: "GPU", color: CARD_COLORS.green, title: "GPU usage enabled" });
    if (o.ragEnabled) tags.push({ label: "RAG", color: CARD_COLORS.amber, title: "Knowledge base enabled" });
    if (o.cfdEnabled) tags.push({ label: "CFD", color: CARD_COLORS.teal, title: "Wind around buildings (OpenFOAM) enabled" });
    if (o.telegramEnabled) tags.push({ label: "Telegram", color: CARD_COLORS.blue, title: "Telegram bot enabled" });
    const nats = { None: "No NATS access", Sub: "NATS: subscribe only", Pub: "NATS: publish only" }[o.natsAccessControl ?? ""];
    if (nats) tags.push({ label: nats, color: CARD_COLORS.red, title: "NATS access control" });
    return tags;
};

export const byText =
    <T,>(text: (item: T) => string | null | undefined) =>
    (a: T, b: T): number =>
        (text(a) ?? "").localeCompare(text(b) ?? "", undefined, { sensitivity: "base", numeric: true });

export const newestFirst = <T extends { id: Id }>(): CardSort<T> => ({ label: "Newest first", compare: (a, b) => b.id.localeCompare(a.id) });

const ROLE_COLORS: Record<string, string> = { Admin: CARD_COLORS.amber, Editor: CARD_COLORS.teal, Viewer: CARD_COLORS.grey };
export const roleTag = (role: string): CardTag => ({ label: role, color: ROLE_COLORS[role] ?? CARD_COLORS.grey, title: "Role" });

// The filter by a value of the items, with the values they have; none when there is nothing to choose
export const optionFilter = <T,>(
    label: string,
    all: string,
    items: T[],
    valueOf: (item: T) => string | number | null | undefined,
    nameOf: (item: T) => string = (item) => String(valueOf(item)),
): CardFilter<T>[] => {
    const names = new Map<string, string>();
    for (const item of items) {
        const value = valueOf(item);
        if (value !== null && value !== undefined && value !== "") names.set(String(value), nameOf(item));
    }
    if (names.size < 2) return [];
    const options = [...names].map(([value, name]) => ({ value, label: name })).sort((a, b) => a.label.localeCompare(b.label));
    return [{ label, all, options, matches: (item, value) => String(valueOf(item)) === value }];
};

export const placeText = (o: { city?: string; country?: string }): string => [o.city, o.country].filter(Boolean).join(", ");
export const addressText = (o: { address?: string; zipCode?: string; city?: string; state?: string; country?: string }): string =>
    [o.address, o.zipCode, o.city, o.state, o.country].filter(Boolean).join(", ");
