// The groups that some data of a FEM model name and its mesh has not, after it was made again or came from another file:
// their data stay, and act on nothing until another group is said for them.
import { FC } from "react";
import type { FemModelSummary } from "./femModelsApi";
import type { Data } from "./modelEdit";
import { groupsOf } from "./modelGroups";
import { MissingGroup, reassign } from "./modelMesh";
import { Form } from "./parts";

interface MissingGroupsProps {
    missing: MissingGroup[];
    summary: FemModelSummary;
    onReassign: (change: (data: Data) => Data) => void;
}

const MissingGroups: FC<MissingGroupsProps> = ({ missing, summary, onReassign }) => {
    const groups = groupsOf(summary).map((g) => g.name);
    return (
        <Form as="section" aria-label="Groups that are not in the mesh">
            <p>
                <b>Groups that are not in this mesh.</b> Their data are kept: say the group they are given to now, or delete them.
            </p>
            {missing.map((m) => (
                <label key={m.name}>
                    {m.name} ({m.paths.join(", ")})
                    <select value="" onChange={(e) => onReassign((data) => reassign(data, m, e.target.value))}>
                        <option value="">Give them to…</option>
                        {groups.map((name) => (
                            <option key={name}>{name}</option>
                        ))}
                    </select>
                </label>
            ))}
        </Form>
    );
};

export default MissingGroups;
