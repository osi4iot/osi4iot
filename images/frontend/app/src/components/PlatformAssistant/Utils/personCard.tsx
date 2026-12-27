// The card of a person: the same wherever the users are listed or chosen
import { AtSign, Clock } from "lucide-react";
import { CardSort, CardView } from "./CardList";
import { byText, CARD_COLORS } from "./cardModel";

interface IPerson {
    firstName: string;
    surname: string;
    login: string;
    email: string;
    lastSeenAtAge?: string;
}

export const personName = (p: IPerson): string => `${p.firstName ?? ""} ${p.surname ?? ""}`.trim() || p.login;

const COLORS = [CARD_COLORS.blue, CARD_COLORS.teal, CARD_COLORS.green, CARD_COLORS.amber, CARD_COLORS.violet, CARD_COLORS.red];
// always the same for a person
const colorOf = (login: string): string => COLORS[[...login].reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % COLORS.length];

export const personCard = (p: IPerson): CardView => ({
    title: personName(p),
    subtitle: p.login,
    icon: `${(p.firstName || p.login).trim().charAt(0)}${(p.surname ?? "").trim().charAt(0)}`.toUpperCase(),
    color: colorOf(p.login),
    lines: [
        { icon: <AtSign size={14} />, text: p.email },
        { icon: <Clock size={14} />, text: p.lastSeenAtAge === "" ? "Has not signed in yet" : p.lastSeenAtAge && `Last seen ${p.lastSeenAtAge} ago` },
    ],
});

export const PERSON_SORTS: CardSort<IPerson>[] = [
    { label: "By name", compare: byText(personName) },
    { label: "By username", compare: byText((p) => p.login) },
];
