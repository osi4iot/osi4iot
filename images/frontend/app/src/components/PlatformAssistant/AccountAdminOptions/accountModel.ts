// The accounts of the platform (docs/arquitectura_cuentas.md): each customer, with its organizations, sites and users
import * as Yup from "yup";

export type AccountRole = "Admin" | "Member";

export interface IAccount {
    id: number;
    accountUid: string;
    name: string;
    acronym: string;
    // that of the main organization of the platform: it is not deleted
    isMain: boolean;
    numOrganizations: number;
    numSites: number;
    numUsers: number;
    created: string;
}

export interface IAccountUser {
    accountId: number;
    userId: number;
    firstName: string;
    surname: string;
    login: string;
    email: string;
    roleInAccount: AccountRole;
    isPlatformAdmin: boolean;
    numOrganizations: number;
    lastSeenAtAge: string;
}

export interface PersonInput {
    firstName: string;
    surname: string;
    email: string;
    login: string;
    password: string;
}

export const EMPTY_PERSON: PersonInput = { firstName: "", surname: "", email: "", login: "", password: "" };

// where the account chosen in the pages of the layer is kept
export const ACCOUNT_CHOSEN = "account.chosen";

// (the rules of admin_api: account.dto.ts)
export const accountSchema = Yup.object().shape({
    name: Yup.string().trim().max(190, "The maximum number of characters allowed is 190").required("Required"),
    acronym: Yup.string()
        .trim()
        .matches(/^[A-Za-z0-9][A-Za-z0-9_ -]{0,19}$/, "Up to 20 letters, digits, spaces, _ and -; the first one, a letter or a digit")
        .required("Required"),
});

export const accountUsersSchema = Yup.object().shape({
    users: Yup.array()
        .of(
            Yup.object().shape({
                firstName: Yup.string().max(127, "The maximum number of characters allowed is 127").required("Required"),
                surname: Yup.string().max(127, "The maximum number of characters allowed is 127").required("Required"),
                email: Yup.string().email("Enter a valid email").max(190, "The maximum number of characters allowed is 190").required("Required"),
                login: Yup.string().matches(/^[a-zA-Z0-9._-]{4,190}$/, { message: "At least 4 of these characters: a-zA-Z0-9._-", excludeEmptyString: true }),
                password: Yup.string().matches(/^[a-zA-Z0-9._-]{8,20}$/, { message: "From 8 to 20 of these characters: a-zA-Z0-9._-", excludeEmptyString: true }),
            }),
        )
        .min(1),
});

// Those chosen of a list, after those already written: in place of the last one if it is blank
export const withChosen = (written: PersonInput[], chosen: { firstName: string; surname: string; email: string }[]): PersonInput[] => {
    if (!chosen.length) return written;
    const last = written[written.length - 1];
    const kept = last && Object.values(last).every((value) => value === "") ? written.slice(0, -1) : written;
    const emails = new Set(kept.map((p) => p.email.toLowerCase()));
    // (without their login: they already have one)
    const added = chosen.filter((p) => !emails.has(p.email.toLowerCase())).map(({ firstName, surname, email }) => ({ ...EMPTY_PERSON, firstName, surname, email }));
    return [...kept, ...added];
};

// The main account is that of the platform: it only has the main organization with its default group. The sites and the
// organizations are made in the others
export const customerAccounts = (accounts: IAccount[]): IAccount[] => accounts.filter((a) => !a.isMain);

// The account a new site or organization is offered: the only one, or the one chosen in the pages of the layer. With several
// and none chosen it is asked, never guessed
export const accountOffered = (accounts: { id: number }[], chosen?: number | null): number | undefined =>
    (accounts.length === 1 ? accounts[0] : accounts.find((a) => a.id === chosen))?.id;

// The account an item is of, for its card and for the filter: nothing with a single account
export const accountNames = (accounts: IAccount[]): Map<number, string> =>
    new Map(accounts.length > 1 ? accounts.map((a) => [Number(a.id), a.name]) : []);
