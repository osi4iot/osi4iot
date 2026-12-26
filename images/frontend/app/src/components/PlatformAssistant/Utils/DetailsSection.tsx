// What something has that is not changed in its form (or has no form): its identifiers, with a button to copy them. In its
// card, also the actions seldom used (children).
import { FC, ReactNode } from "react";
import styled from "styled-components";
import { Copy } from "lucide-react";
import { toast } from "react-toastify";
import { focusRing, panelColors as c } from "../DigitalTwin3DViewer/AssistantPanel/controls";

const Box = styled.details`
    border: 1px solid ${c.border};
    border-radius: 10px;
    padding: 10px 14px;
    font-size: 13px;
    color: ${c.text};

    summary {
        cursor: pointer;
        color: ${c.textSecondary};
        ${focusRing}
    }
    dl {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr);
        gap: 6px 16px;
        margin: 10px 0 0;
    }
    dt {
        color: ${c.textMuted};
    }
    dd {
        margin: 0;
        overflow-wrap: anywhere;
    }
    .more {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        margin-top: 12px;
    }
    dd button {
        margin-left: 8px;
        padding: 0;
        color: ${c.textMuted};
        background: none;
        border: none;
        vertical-align: middle;
        cursor: pointer;
        ${focusRing}
    }
    dd button:hover {
        color: ${c.accentText};
    }
`;

export interface Detail {
    label: string;
    value: string | number | null | undefined;
    copy?: boolean;
}

const DetailsSection: FC<{ details: Detail[]; children?: ReactNode }> = ({ details, children }) => {
    const copy = (d: Detail) => {
        void navigator.clipboard
            ?.writeText(String(d.value))
            .then(() => toast.success(`${d.label} copied`))
            .catch(() => toast.error("It could not be copied"));
    };
    return (
        <Box data-wide>
            <summary>Details</summary>
            <dl>
                {details
                    .filter((d) => d.value !== null && d.value !== undefined && d.value !== "")
                    .flatMap((d) => [
                        <dt key={`${d.label} name`}>{d.label}</dt>,
                        <dd key={d.label}>
                            {d.value}
                            {d.copy && (
                                <button type="button" aria-label={`Copy ${d.label}`} title="Copy" onClick={() => copy(d)}>
                                    <Copy size={14} />
                                </button>
                            )}
                        </dd>,
                    ])}
            </dl>
            {children && <div className="more">{children}</div>}
        </Box>
    );
};

export default DetailsSection;
