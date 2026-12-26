import { FC, useState } from "react";
import { Copy, Eye, FileText, Sparkles } from "lucide-react";
import { CardView } from "../Utils/CardList";
import { CardButton, DownloadButton } from "../Utils/cardActions";
import { CARD_COLORS } from "../Utils/cardModel";
import DeleteIcon from "../Utils/DeleteIcon";
import EditIcon from "../Utils/EditIcon";
import DeleteModal from "../../Tools/DeleteModal";
import formatDateString from "../../../tools/formatDate";
import { ISkillSummary, formatSkillSize } from "../Utils/skills";

// The skills of a scope (platform or group), as SkillsContainer lists them.

export interface ISkillActions {
    // Opens the skill: to edit it, or only to view it when it is read-only
    // (built-in, or another scope's).
    edit: (name: string) => void;
    duplicate: (name: string) => void;
    download: (name: string) => void;
    // Deletes the skill; a skill in use is not deleted (the container asks
    // whether to delete it anyway).
    remove: (name: string, done: () => void) => void;
}

const DeleteSkillModal: FC<{ rowIndex: number; name: string; actions: ISkillActions }> = ({
    rowIndex,
    name,
    actions,
}) => {
    const [isSubmitting, setIsSubmitting] = useState(false);
    const action = (hideModal: () => void) =>
        actions.remove(name, () => {
            setIsSubmitting(false);
            hideModal();
        });
    const [showModal] = DeleteModal(
        "DELETE SKILL",
        `Are you sure to delete the skill ${name}?`,
        "The AI agents that use it will no longer have it.",
        action,
        isSubmitting,
        () => setIsSubmitting(true),
    );
    return <DeleteIcon action={showModal} rowIndex={rowIndex} />;
};

// readOnly: the skills of another scope (the platform's, in a group),
// which can only be viewed, duplicated and downloaded. A built-in skill is
// read-only too.
export const skillCard = (skill: ISkillSummary, index: number, actions: ISkillActions, readOnly = false): CardView => {
    const viewOnly = readOnly || skill.builtin;
    return {
        title: skill.name,
        subtitle: skill.version && `Version ${skill.version}`,
        icon: <Sparkles size={22} />,
        color: CARD_COLORS.violet,
        description: skill.description,
        lines: [
            {
                icon: <FileText size={14} />,
                text: [`${skill.files.length} file${skill.files.length === 1 ? "" : "s"}`, formatSkillSize(skill.size), formatDateString(skill.lastModified)].join(" · "),
            },
        ],
        tags: [
            ...(skill.builtin ? [{ label: "Built-in", color: CARD_COLORS.blue, title: "Built-in skill of the platform: read-only" }] : []),
            ...skill.requiresMcp.map((server) => ({ label: server, color: CARD_COLORS.teal, title: "MCP server it needs" })),
        ],
        // a SKILL.md that would not load (changed outside the platform)
        error: skill.error,
        actions: (
            <>
                {viewOnly ? (
                    <CardButton type="button" onClick={() => actions.edit(skill.name)}>
                        <Eye size={14} /> View
                    </CardButton>
                ) : (
                    <span onClick={() => actions.edit(skill.name)}>
                        <EditIcon rowIndex={index} />
                    </span>
                )}
                <CardButton type="button" title="A new skill to adapt" onClick={() => actions.duplicate(skill.name)}>
                    <Copy size={14} /> Duplicate
                </CardButton>
                <DownloadButton title="Download as .zip" onClick={() => actions.download(skill.name)} />
                {!viewOnly && <DeleteSkillModal rowIndex={index} name={skill.name} actions={actions} />}
            </>
        ),
    };
};
