import { randomUUID } from "crypto";

// The uid of a group, an asset, a topic… : what names it outside the platform (the subjects of its devices, the files that
// are taken to another one). It is a whole random uuid, so that no two are ever the same, in this platform or in another;
// unlike the ids (types/id.ts) it does not say when it was made.
export const newUid = (): string => randomUUID().replace(/-/g, "");
export const newGroupUid = (): string => randomUUID().replace(/-/g, "_");

// The same, made by the database
export const NEW_UID_SQL = "replace(gen_random_uuid()::text, '-', '')";
