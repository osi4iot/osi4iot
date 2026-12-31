// The names of the usual materials, or of the steel profiles, as the options of a datalist.
import { FC } from "react";
import { MATERIALS, PROFILES } from "./catalogue";

const SuggestedNames: FC<{ table: "materials" | "profiles" }> = ({ table }) => (
    <>
        {(table === "profiles" ? PROFILES : MATERIALS).map((name) => (
            <option key={name} value={name} />
        ))}
    </>
);

export default SuggestedNames;
