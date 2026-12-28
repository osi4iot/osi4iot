// The icon of a custom asset or sensor (docs/grafo_assets.md §23): one of the library, which has also
// those the organization brought, or an SVG file.
import { ChangeEvent, FC, useMemo, useRef, useState } from "react";
import styled from "styled-components";
import { Upload } from "lucide-react";
import { focusRing, panelColors as c } from "../DigitalTwin3DViewer/AssistantPanel/controls";
import { IconUse, LibraryIcon, iconFileProblem, iconImage, libraryIcons } from "./iconLibrary";

const Box = styled.fieldset`
    margin: 0;
    padding: 8px;
    border: 1px solid ${c.border};
    border-radius: 6px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;

    legend {
        color: ${c.textMuted};
        padding: 0 4px;
    }
    .top {
        display: flex;
        align-items: center;
        gap: 8px;
    }
    .top img {
        width: 40px;
        height: 40px;
        flex: none;
    }
    .top input {
        flex: 1;
        min-width: 0;
    }
    .chosen {
        color: ${c.text};
        overflow-wrap: anywhere;
    }
`;

const Grid = styled.div`
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(36px, 1fr));
    gap: 4px;
    max-height: 168px;
    overflow-y: auto;

    p {
        grid-column: 1 / -1;
        margin: 4px 0 0;
        font-size: 12px;
        color: ${c.textMuted};
    }
    button {
        height: 36px;
        padding: 5px;
        justify-content: center;
        ${focusRing}
    }
    button[aria-pressed="true"] {
        border-color: ${c.accent};
        background: ${c.raised};
    }
    img {
        width: 24px;
        height: 24px;
    }
`;

const images = new Map<string, string>();
const imageOf = (svg: string): string => {
    let url = images.get(svg);
    if (url === undefined) {
        url = iconImage(svg);
        images.set(svg, url);
    }
    return url;
};

const IconField: FC<{
    use: IconUse;
    value: LibraryIcon;
    own: LibraryIcon[];
    onChange: (icon: LibraryIcon) => void;
    onProblem: (problem: string | null) => void;
}> = ({ use, value, own, onChange, onProblem }) => {
    const [query, setQuery] = useState("");
    const file = useRef<HTMLInputElement>(null);
    const text = query.trim().toLowerCase();
    // one library: the icons that the organization brought (SVG files) are in it, first
    const icons = useMemo(() => [...own, ...libraryIcons(use)].filter((i) => !text || i.name.toLowerCase().includes(text)), [own, use, text]);
    const upload = async (e: ChangeEvent<HTMLInputElement>) => {
        const chosen = e.target.files?.[0];
        e.target.value = "";
        if (!chosen) return;
        const svg = await chosen.text();
        const problem = iconFileProblem(svg);
        onProblem(problem);
        if (!problem) onChange({ name: chosen.name, svg });
    };
    const button = (icon: LibraryIcon, key: number) => (
        <button key={key} type="button" title={icon.name} aria-label={icon.name} aria-pressed={icon.svg === value.svg} onClick={() => onChange(icon)}>
            <img src={imageOf(icon.svg)} alt="" />
        </button>
    );
    return (
        <Box>
            <legend>Icon</legend>
            <div className="top">
                <img src={imageOf(value.svg)} alt="" />
                <span className="chosen">{value.name}</span>
            </div>
            <div className="top">
                <input type="search" aria-label="Search an icon" placeholder="Search an icon" value={query} onChange={(e) => setQuery(e.target.value)} />
                <button type="button" onClick={() => file.current?.click()}>
                    <Upload size={14} /> SVG file…
                </button>
                <input ref={file} type="file" accept=".svg,image/svg+xml" aria-label="SVG file of the icon" hidden onChange={(e) => void upload(e)} />
            </div>
            <Grid>
                {icons.map(button)}
                {icons.length === 0 && <p>No icon has that name: it may be an SVG file</p>}
            </Grid>
        </Box>
    );
};

export default IconField;
