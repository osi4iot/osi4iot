import { customAlphabet } from "nanoid";

// The uid of what is made here (a node of a pipeline, an ML model): 128 random bits, as many as a uuid, so that no two are
// ever the same, in this platform or in another. With crypto.getRandomValues, which does not need https as randomUUID does
export const newUid = customAlphabet("0123456789abcdef", 32);
