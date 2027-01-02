// Before somebody with a role by folders deploys tabs that reached the whole group: from then on they only reach the asset of
// the digital twin (docs/roles_por_carpetas.md §5.2).
import { FC, useEffect, useRef } from "react";
import { PrimaryButton, SecondaryButton } from "../AssistantPanel/controls";
import { Back, Box } from "./ViewTabDialog";

const LimitTabsDialog: FC<{ tabs: string[]; onDeploy: () => void; onClose: () => void }> = ({ tabs, onDeploy, onClose }) => {
    const boxRef = useRef<HTMLDivElement>(null);
    useEffect(() => boxRef.current?.focus(), []);
    const title = tabs.length === 1 ? `Limit “${tabs[0]}” to this asset?` : `Limit ${tabs.length} tabs to this asset?`;
    return (
        <Back onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
            <Box ref={boxRef} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} onKeyDown={(e) => e.key === "Escape" && onClose()}>
                <h2>{title}</h2>
                {tabs.length > 1 && (
                    <ul>
                        {tabs.map((name) => (
                            <li key={name}>{name}</li>
                        ))}
                    </ul>
                )}
                <p>
                    Your role is for some folders, so what you deploy only reaches the asset of this digital twin and its subassets. If its nodes use the
                    topics, the states or the data of other assets, those nodes will stop working.
                </p>
                <p>It reaches the whole group again when an administrator deploys it with some change.</p>
                <footer>
                    <SecondaryButton type="button" onClick={onClose}>
                        Cancel
                    </SecondaryButton>
                    <PrimaryButton type="button" onClick={onDeploy}>
                        Deploy
                    </PrimaryButton>
                </footer>
            </Box>
        </Back>
    );
};

export default LimitTabsDialog;
