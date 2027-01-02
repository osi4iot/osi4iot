// The bar with the tabs of the pipeline, over the canvas: which one is shown, its class, its state and whether it has
// changes that are not deployed; and the menu of each one.
import { FC, KeyboardEvent, ReactNode, useEffect, useRef, useState } from "react";
import styled from "styled-components";
import {
    ArrowLeft,
    ArrowRight,
    CircleStop,
    CloudUpload,
    Copy,
    Download,
    Eye,
    FolderLock,
    GitCompare,
    MoreVertical,
    Pencil,
    Play,
    Plus,
    Power,
    Rocket,
    Trash2,
    Undo2,
    Workflow,
} from "lucide-react";
import { usePersistentState } from "../../../../state/uiStore";
import { scrollbarStyle } from "../../../Tools/FormTools";
import { EditorPipeline, MAX_TABS, MAX_TAB_NAME } from "./editorTabs";
import type { TabLevel } from "../../GroupAdminOptions/groupRolesApi";
import type { PipelineTabClass } from "./pipelineFile";

export const TAB_BAR_HEIGHT = 38;

export const CLASS_COLOR: Record<PipelineTabClass, string> = { View: "#6cb2d6", Operate: "#d99a4e" };
const CLASS_HELP: Record<PipelineTabClass, string> = {
    View: "View: flows that show, compute and simulate",
    Operate: "Operate: flows that change the state: save, alarm, notify, launch",
};
const STATUS_COLOR: Record<string, string> = { running: "#4caf7d", error: "#e5534b", stopped: "#8d949e" };

export type TabAction =
    | "rename"
    | "duplicate"
    | "left"
    | "right"
    | "class"
    | "enabled"
    | "start"
    | "stop"
    | "deploy"
    | "discard"
    | "changes"
    | "download"
    | "delete";

const Bar = styled.div`
    position: absolute;
    z-index: 900;
    height: ${TAB_BAR_HEIGHT}px;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 6px;
    box-sizing: border-box;
    background: #16181c;
    border-bottom: 1px solid #2c3137;
    color: #d5d9de;
    font:
        500 13px Roboto,
        "Helvetica Neue",
        Arial,
        sans-serif;

    .tabs {
        display: flex;
        gap: 4px;
        min-width: 0;
        overflow-x: auto;
        scrollbar-width: none;
    }
    .tab {
        flex: none;
        display: flex;
        align-items: center;
        height: 30px;
        border-radius: 7px;
        border: 1px solid transparent;
    }
    .tab[data-active="true"] {
        background: #23272d;
        border-color: #3a4149;
    }
    .tab[data-off="true"] .name {
        opacity: 0.5;
        text-decoration: line-through;
    }
    button {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 28px;
        padding: 0 8px;
        border: none;
        border-radius: 6px;
        background: transparent;
        color: inherit;
        font: inherit;
        white-space: nowrap;
        cursor: pointer;
    }
    button:hover {
        background: #2b3037;
    }
    button:focus-visible {
        outline: 2px solid #3d82f0;
        outline-offset: -2px;
    }
    button.more {
        padding: 0 3px;
    }
    svg {
        width: 15px;
        height: 15px;
        flex: none;
    }
    .dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        flex: none;
    }
    .changed {
        color: #f2b84b;
        font-weight: 700;
    }
    input {
        width: 150px;
        height: 24px;
        margin: 0 6px;
        border: 1px solid #3d82f0;
        border-radius: 5px;
        background: #0f1114;
        color: #e6e8eb;
        font: inherit;
        padding: 0 6px;
    }
    .runs {
        margin-left: auto;
    }
    .runs + select {
        margin-left: 0;
    }
    select {
        margin-left: auto;
        height: 26px;
        border: 1px solid #3a4149;
        border-radius: 6px;
        background: #16181c;
        color: inherit;
        font: inherit;
    }
`;

const Menu = styled.div`
    position: fixed;
    z-index: 1200;
    width: 232px;
    max-height: calc(100vh - 160px);
    overflow-y: auto;
    padding: 6px;
    background: #16181c;
    border: 1px solid #2c3137;
    border-radius: 10px;
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
    ${scrollbarStyle}

    button {
        width: 100%;
    }
    button:disabled {
        opacity: 0.4;
        cursor: not-allowed;
        background: transparent;
    }
    hr {
        border: 0;
        border-top: 1px solid #2c3137;
        margin: 5px 4px;
    }
`;

interface Props {
    pipeline: EditorPipeline;
    // that of each tab, by its uid (running, stopped, error)
    status: Record<string, string>;
    top: number;
    left: number;
    right: number;
    onShow: (tabUid: string) => void;
    onAdd: (tabClass: PipelineTabClass) => void;
    // returns why the name is not valid, or null
    onRename: (tabUid: string, name: string) => string | null;
    onAction: (action: Exclude<TabAction, "rename">, tabUid: string) => void;
    // what the role of who looks lets it do with the tabs of each class (Workspace/viewerRole.ts); all of them by default
    levels?: Record<PipelineTabClass, TabLevel>;
    // shows what was launched in the pipeline
    onActionRuns?: () => void;
}

const EDITS_ALL: Record<PipelineTabClass, TabLevel> = { View: "edit", Operate: "edit" };
const CLASSES = ["View", "Operate"] as const;

const PipelineTabBar: FC<Props> = ({ pipeline, status, top, left, right, onShow, onAdd, onRename, onAction, levels = EDITS_ALL, onActionRuns }) => {
    const edits = (tabClass: PipelineTabClass) => levels[tabClass] === "edit";
    const editsAll = CLASSES.every(edits);
    const { tabs, active } = pipeline;
    const [menu, setMenu] = useState<{ tabUid: string; x: number; y: number } | null>(null); // tabUid "": that of "+"
    const [renaming, setRenaming] = useState<string | null>(null);
    const [name, setName] = useState("");
    const [problem, setProblem] = useState<string | null>(null);
    const [filter, setFilter] = usePersistentState<"all" | PipelineTabClass>("pipeline.tabFilter", "all");
    const barRef = useRef<HTMLDivElement>(null);
    const menuRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!menu) return;
        const close = (event: Event) => {
            if (!menuRef.current?.contains(event.target as Node)) setMenu(null);
        };
        const onKey = (event: globalThis.KeyboardEvent) => event.key === "Escape" && setMenu(null);
        document.addEventListener("pointerdown", close, true);
        document.addEventListener("keydown", onKey);
        menuRef.current?.querySelector("button")?.focus();
        return () => {
            document.removeEventListener("pointerdown", close, true);
            document.removeEventListener("keydown", onKey);
        };
    }, [menu]);
    useEffect(() => {
        barRef.current?.querySelector('[data-active="true"]')?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
    }, [active]);

    const startRenaming = (tabUid: string) => {
        setName(tabs.find((tab) => tab.tabUid === tabUid)?.name ?? "");
        setProblem(null);
        setRenaming(tabUid);
    };
    const endRenaming = (keep: boolean) => {
        if (!renaming) return;
        const why = keep ? onRename(renaming, name) : null;
        setProblem(why);
        if (!why) setRenaming(null);
    };
    const openMenu = (tabUid: string, target: Element) => {
        const box = target.getBoundingClientRect();
        setMenu({ tabUid, x: Math.max(8, Math.min(box.left, window.innerWidth - 240)), y: box.bottom + 4 });
    };

    const shown = tabs.filter((tab) => filter === "all" || tab.class === filter || tab.tabUid === active);
    const hasBoth = new Set(tabs.map((tab) => tab.class)).size > 1;
    const of = menu && tabs.find((tab) => tab.tabUid === menu.tabUid);
    const index = of ? tabs.indexOf(of) : -1;
    const isStored = of?.revision !== undefined;

    const item = (action: TabAction, icon: ReactNode, text: string, disabled = false) => (
        <button
            type="button"
            role="menuitem"
            disabled={disabled}
            onClick={() => {
                setMenu(null);
                if (action === "rename") startRenaming(menu!.tabUid);
                else onAction(action, menu!.tabUid);
            }}
        >
            {icon}
            {text}
        </button>
    );

    return (
        <Bar ref={barRef} style={{ top, left, right }} data-testid="pipeline-tabs">
            <div className="tabs" role="tablist" aria-label="Tabs of the pipeline">
                {shown.map((tab) => {
                    const state = tab.enabled ? status[tab.tabUid] : undefined;
                    const isActive = tab.tabUid === active;
                    const Icon = tab.class === "View" ? Eye : Workflow;
                    const title = [
                        CLASS_HELP[tab.class],
                        tab.enabled ? state && `Status: ${state}` : "Disabled: it does not run",
                        tab.changes > 0 && "Changes not deployed",
                        tab.limited && "It only reaches the asset of this digital twin: somebody with a role by folders saved it",
                        !edits(tab.class) && "Your role does not change it",
                    ];
                    return (
                        <div className="tab" key={tab.tabUid} data-active={isActive} data-off={!tab.enabled}>
                            {renaming === tab.tabUid ? (
                                <input
                                    autoFocus
                                    aria-label="Name of the tab"
                                    aria-invalid={!!problem}
                                    title={problem ?? undefined}
                                    maxLength={MAX_TAB_NAME}
                                    value={name}
                                    onChange={(e) => setName(e.target.value)}
                                    onBlur={() => (onRename(tab.tabUid, name), setRenaming(null))}
                                    onKeyDown={(e: KeyboardEvent) => {
                                        if (e.key === "Enter") endRenaming(true);
                                        if (e.key === "Escape") endRenaming(false);
                                    }}
                                />
                            ) : (
                                <button
                                    type="button"
                                    role="tab"
                                    aria-selected={isActive}
                                    title={title.filter(Boolean).join("\n")}
                                    onClick={() => onShow(tab.tabUid)}
                                    onDoubleClick={() => edits(tab.class) && startRenaming(tab.tabUid)}
                                    onContextMenu={(e) => {
                                        e.preventDefault();
                                        if (levels[tab.class] !== "see") openMenu(tab.tabUid, e.currentTarget);
                                    }}
                                >
                                    <Icon color={CLASS_COLOR[tab.class]} aria-label={tab.class} />
                                    <span className="name">{tab.name}</span>
                                    {tab.limited && <FolderLock aria-label="Limited to its asset" />}
                                    {state && <span className="dot" style={{ background: STATUS_COLOR[state] ?? "#8d949e" }} />}
                                    {tab.changes > 0 && (
                                        <span className="changed" aria-label="Changes not deployed">
                                            •
                                        </span>
                                    )}
                                </button>
                            )}
                            {isActive && renaming !== tab.tabUid && levels[tab.class] !== "see" && (
                                <button
                                    type="button"
                                    className="more"
                                    aria-haspopup="menu"
                                    aria-label={`Options of the tab ${tab.name}`}
                                    onClick={(e) => openMenu(tab.tabUid, e.currentTarget)}
                                >
                                    <MoreVertical />
                                </button>
                            )}
                        </div>
                    );
                })}
            </div>
            {CLASSES.some(edits) && <button
                type="button"
                aria-label="New tab"
                aria-haspopup="menu"
                title={tabs.length < MAX_TABS ? "New tab" : `A pipeline has at most ${MAX_TABS} tabs`}
                disabled={tabs.length >= MAX_TABS}
                onClick={(e) => openMenu("", e.currentTarget)}
            >
                <Plus />
            </button>}
            {onActionRuns && (
                <button type="button" className="runs" title="What was launched in this pipeline, by whom and how it ended" onClick={onActionRuns}>
                    <Rocket />
                    Actions
                </button>
            )}
            {hasBoth && (
                <select aria-label="Tabs shown" value={filter} onChange={(e) => setFilter(e.target.value as "all" | PipelineTabClass)}>
                    <option value="all">All</option>
                    <option value="View">View</option>
                    <option value="Operate">Operate</option>
                </select>
            )}
            {menu && (
                <Menu ref={menuRef} role="menu" style={{ left: menu.x, top: menu.y }}>
                    {!of &&
                        CLASSES.filter(edits).map((tabClass) => (
                            <button
                                type="button"
                                role="menuitem"
                                key={tabClass}
                                title={CLASS_HELP[tabClass]}
                                onClick={() => {
                                    setMenu(null);
                                    onAdd(tabClass);
                                }}
                            >
                                {tabClass === "View" ? <Eye color={CLASS_COLOR.View} /> : <Workflow color={CLASS_COLOR.Operate} />}
                                New {tabClass} tab
                            </button>
                        ))}
                    {of && (
                        <>
                            {edits(of.class) && item("deploy", <CloudUpload />, "Deploy this tab")}
                            {item("start", <Play />, "Start", !isStored || !of.enabled)}
                            {item("stop", <CircleStop />, "Stop", !isStored || !of.enabled)}
                        </>
                    )}
                    {of && edits(of.class) && (
                        <>
                            <hr />
                            {item("rename", <Pencil />, "Rename")}
                            {item("duplicate", <Copy />, "Duplicate", tabs.length >= MAX_TABS)}
                            {item("left", <ArrowLeft />, "Move left", index === 0 || !editsAll)}
                            {item("right", <ArrowRight />, "Move right", index === tabs.length - 1 || !editsAll)}
                            {item(
                                "class",
                                of.class === "View" ? <Workflow /> : <Eye />,
                                `Change to ${of.class === "View" ? "Operate" : "View"}`,
                                !editsAll,
                            )}
                            {item("enabled", <Power />, of.enabled ? "Disable" : "Enable")}
                            <hr />
                            {item("download", <Download />, "Download YAML")}
                            {item("changes", <GitCompare />, "Changes…", of.changes === 0)}
                            {item("discard", <Undo2 />, "Discard changes", of.changes === 0)}
                            {item("delete", <Trash2 />, "Delete")}
                        </>
                    )}
                </Menu>
            )}
        </Bar>
    );
};

export default PipelineTabBar;
