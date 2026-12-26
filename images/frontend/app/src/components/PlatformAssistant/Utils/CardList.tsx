// The rows of a table as cards: of each one, only what tells it from the others; the rest is in its form (Edit). With a
// search, an order, and the filters that make sense in each page; also to choose some of them (selection). Refresh tokens
// and the lists by date go on as tables.
import { ReactNode, useMemo, useState } from "react";
import styled from "styled-components";
import { ChevronLeft, ChevronRight, Plus, RefreshCw } from "lucide-react";
import { focusRing, panelColors as c } from "../DigitalTwin3DViewer/AssistantPanel/controls";
import { CardActions } from "./cardActions";
import DetailsSection, { Detail } from "./DetailsSection";

export const CARDS_PER_PAGE = 24;

export interface CardTag {
    label: string;
    color: string;
    title?: string;
}

export interface CardView {
    title: string;
    // in place of the title: one that is changed there
    titleNode?: ReactNode;
    subtitle?: string;
    // an icon, or the initials of a person
    icon: ReactNode;
    color: string;
    // secondary data, each one with its icon; without text it is not shown
    lines?: { icon: ReactNode; text?: string | null }[];
    tags?: CardTag[];
    description?: string;
    error?: string;
    actions?: ReactNode;
    // of what has no form (or not for everybody): folded in the card, with the actions seldom used
    details?: Detail[];
    moreActions?: ReactNode;
}

export interface CardSort<T> {
    label: string;
    compare: (a: T, b: T) => number;
}

export interface CardFilter<T> {
    // what it says when nothing is chosen: "All the organizations"
    all: string;
    label: string;
    options: { value: string; label: string }[];
    matches: (item: T, value: string) => boolean;
}

interface CardListProps<T> {
    title?: string;
    hint?: string;
    items: T[];
    keyOf: (item: T) => string | number;
    // index: that of the item in items, whatever the order shown
    card: (item: T, index: number) => CardView;
    // what the search looks at, besides the texts of the card
    searchText?: (item: T) => (string | number | null | undefined)[];
    sorts: CardSort<T>[];
    filters?: CardFilter<T>[];
    // "organization": of the button that makes one, and of the counts
    itemName: string;
    onCreate?: () => void;
    reload?: () => void;
    extraButtons?: ReactNode;
    // the cards are to choose one or several; those chosen go on so whatever is searched
    selection?: { multiple: boolean; selected: T[]; onChange: (selected: T[]) => void };
}

const Page = styled.div`
    width: 100%;
    box-sizing: border-box;
    padding: 12px 16px 16px;
    display: flex;
    flex-direction: column;
    gap: 14px;
    flex: 1 0 auto;
    color: ${c.text};
    font-size: 13px;
`;

const Bar = styled.div`
    display: flex;
    align-items: center;
    justify-content: flex-end;
    flex-wrap: wrap;
    gap: 8px;

    h1 {
        margin: 0;
        font-size: 18px;
        font-weight: 600;
    }
    .hint {
        color: ${c.textMuted};
    }
    .space {
        margin-right: auto;
    }
    .count {
        padding: 2px 9px;
        border-radius: 10px;
        font-size: 12px;
        color: ${c.textMuted};
        background: ${c.track};
    }
    input,
    select,
    button {
        font-size: 13px;
        color: ${c.text};
        background: ${c.field};
        border: 1px solid ${c.border};
        border-radius: 6px;
        padding: 6px 10px;
        ${focusRing}
    }
    input {
        width: 230px;
        max-width: 100%;
        box-sizing: border-box;
    }
    button {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        cursor: pointer;
        background: ${c.raised};
    }
    button:hover:not(:disabled) {
        background: ${c.hover};
    }
    button:disabled {
        color: ${c.textDisabled};
        cursor: default;
    }
    button.primary {
        color: white;
        background: ${c.accentStrong};
        border-color: ${c.accentStrong};
    }
    button.primary:hover {
        background: ${c.accentHover};
    }
`;

const Grid = styled.ul`
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr));
    gap: 14px;
`;

const Card = styled.li<{ $color: string; $selected?: boolean }>`
    display: flex;
    flex-direction: column;
    gap: 12px;
    min-width: 0;
    padding: 16px;
    box-sizing: border-box;
    border: 1px solid ${(p) => (p.$selected ? c.accentStrong : c.border)};
    box-shadow: ${(p) => (p.$selected ? `0 0 0 1px ${c.accentStrong}` : "none")};
    border-radius: 12px;
    background: linear-gradient(160deg, ${(p) => p.$color}14, transparent 45%), ${c.surfaceSolid};
    transition:
        border-color 0.15s,
        transform 0.15s,
        box-shadow 0.15s;

    &:hover {
        border-color: ${(p) => p.$color}88;
        transform: translateY(-2px);
        box-shadow: 0 8px 22px rgba(0, 0, 0, 0.35);
    }
    @media (prefers-reduced-motion: reduce) {
        transition: none;
        &:hover {
            transform: none;
        }
    }

    header {
        display: flex;
        align-items: center;
        gap: 12px;
        min-width: 0;
    }
    header > i {
        flex: none;
        display: grid;
        place-items: center;
        width: 44px;
        height: 44px;
        border-radius: 11px;
        font-style: normal;
        font-size: 15px;
        font-weight: 600;
        color: ${(p) => p.$color};
        background: ${(p) => p.$color}26;
    }
    header > div {
        min-width: 0;
        flex: 1;
    }
    header > img,
    header > i img {
        width: 28px;
        height: 28px;
    }
    /* the whole card chooses it */
    > label {
        display: flex;
        flex-direction: column;
        gap: 10px;
        flex: 1;
        margin: -16px;
        padding: 16px;
        cursor: pointer;
    }
    > label input {
        flex: none;
        width: 18px;
        height: 18px;
        margin: 0;
        accent-color: ${c.accentStrong};
        ${focusRing}
    }
    .description {
        color: ${c.textSecondary};
        display: -webkit-box;
        -webkit-line-clamp: 3;
        -webkit-box-orient: vertical;
        overflow: hidden;
        overflow-wrap: anywhere;
    }
    .error {
        color: ${c.danger};
        overflow-wrap: anywhere;
    }
    h2 {
        margin: 0;
        font-size: 15px;
        font-weight: 600;
        line-height: 1.3;
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        overflow: hidden;
        overflow-wrap: anywhere;
    }
    .subtitle {
        color: ${c.textMuted};
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .line {
        display: flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        color: ${c.textSecondary};
    }
    .line svg {
        flex: none;
        color: ${c.textMuted};
    }
    .line span {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .tags {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
    }
    footer {
        display: flex;
        flex-wrap: wrap;
        gap: 8px;
        margin-top: auto;
        padding-top: 12px;
        border-top: 1px solid ${c.divider};
    }
`;

const Tag = styled.span<{ $color: string }>`
    padding: 2px 9px;
    border-radius: 10px;
    font-size: 12px;
    color: ${(p) => p.$color};
    background: ${(p) => p.$color}22;
`;

const Empty = styled.p`
    margin: 40px auto;
    color: ${c.textMuted};
`;

const plain = (text: string): string =>
    text
        .normalize("NFD")
        .replace(/\p{Diacritic}/gu, "")
        .toLowerCase();

const NO_FILTERS: never[] = [];

const CardList = <T,>({
    title,
    hint,
    items,
    keyOf,
    card,
    searchText,
    sorts,
    filters = NO_FILTERS,
    itemName,
    onCreate,
    reload,
    extraButtons,
    selection,
}: CardListProps<T>) => {
    const [search, setSearch] = useState("");
    const [sort, setSort] = useState(0);
    const [chosen, setChosen] = useState<Record<string, string>>({});
    const [page, setPage] = useState(0);

    const cards = useMemo(() => items.map((item, index) => ({ item, view: card(item, index) })), [items, card]);
    const shown = useMemo(() => {
        const words = plain(search).split(/\s+/).filter(Boolean);
        return cards
            .filter(({ item, view }) => {
                if (filters.some((f) => chosen[f.label] && !f.matches(item, chosen[f.label]))) return false;
                if (!words.length) return true;
                const text = plain(
                    [
                        view.title,
                        view.subtitle,
                        view.description,
                        ...(view.lines ?? []).map((l) => l.text),
                        ...(view.tags ?? []).map((t) => t.label),
                        ...(view.details ?? []).map((d) => d.value),
                        ...(searchText?.(item) ?? []),
                    ].join(" "),
                );
                return words.every((w) => text.includes(w));
            })
            .sort((a, b) => sorts[sort].compare(a.item, b.item));
    }, [cards, search, sort, sorts, filters, chosen, searchText]);

    const pages = Math.max(1, Math.ceil(shown.length / CARDS_PER_PAGE));
    // (one deleted may leave the last page empty)
    const at = Math.min(page, pages - 1);
    const names = (n: number) => `${n} ${itemName}${n === 1 ? "" : "s"}`;

    const chosenKeys = new Set(selection?.selected.map(keyOf));
    const toggle = (item: T) => {
        if (!selection) return;
        if (!selection.multiple) selection.onChange([item]);
        else if (chosenKeys.has(keyOf(item))) selection.onChange(selection.selected.filter((s) => keyOf(s) !== keyOf(item)));
        else selection.onChange([...selection.selected, item]);
    };

    const content = (item: T, view: CardView) => (
        <>
            <header>
                <i aria-hidden="true">{view.icon}</i>
                <div>
                    {view.titleNode ?? <h2 title={view.title}>{view.title}</h2>}
                    {view.subtitle && (
                        <div className="subtitle" title={view.subtitle}>
                            {view.subtitle}
                        </div>
                    )}
                </div>
                {selection && (
                    <input
                        type={selection.multiple ? "checkbox" : "radio"}
                        aria-label={view.title}
                        checked={chosenKeys.has(keyOf(item))}
                        onChange={() => toggle(item)}
                    />
                )}
            </header>
            {view.description && (
                <div className="description" title={view.description}>
                    {view.description}
                </div>
            )}
            {view.lines?.map(
                (l, i) =>
                    l.text && (
                        <div key={i} className="line" title={l.text}>
                            {l.icon}
                            <span>{l.text}</span>
                        </div>
                    ),
            )}
            {!!view.tags?.length && (
                <div className="tags">
                    {view.tags.map((t) => (
                        <Tag key={t.label} $color={t.color} title={t.title}>
                            {t.label}
                        </Tag>
                    ))}
                </div>
            )}
            {view.error && <div className="error">{view.error}</div>}
        </>
    );

    return (
        <Page>
            <Bar>
                {title && <h1>{title}</h1>}
                <span className="count" role="status">
                    {shown.length === items.length ? names(items.length) : `${shown.length} of ${names(items.length)}`}
                </span>
                {hint && <span className="hint">{hint}</span>}
                {selection?.multiple && (
                    <>
                        <button
                            type="button"
                            disabled={!shown.length}
                            onClick={() => selection.onChange([...selection.selected, ...shown.map((s) => s.item).filter((i) => !chosenKeys.has(keyOf(i)))])}
                        >
                            Select all
                        </button>
                        <button type="button" disabled={!chosenKeys.size} onClick={() => selection.onChange([])}>
                            Clear
                        </button>
                        <span>{chosenKeys.size} selected</span>
                    </>
                )}
                <span className="space" />
                <input
                    type="search"
                    aria-label="Search"
                    placeholder="Search"
                    value={search}
                    // (inside a form it would send it)
                    onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
                    onChange={(e) => {
                        setSearch(e.target.value);
                        setPage(0);
                    }}
                />
                {filters.map((f) => (
                    <select
                        key={f.label}
                        aria-label={f.label}
                        value={chosen[f.label] ?? ""}
                        onChange={(e) => {
                            setChosen((now) => ({ ...now, [f.label]: e.target.value }));
                            setPage(0);
                        }}
                    >
                        <option value="">{f.all}</option>
                        {f.options.map((o) => (
                            <option key={o.value} value={o.value}>
                                {o.label}
                            </option>
                        ))}
                    </select>
                ))}
                {sorts.length > 1 && (
                    <select aria-label="Order" value={sort} onChange={(e) => setSort(Number(e.target.value))}>
                        {sorts.map((s, i) => (
                            <option key={s.label} value={i}>
                                {s.label}
                            </option>
                        ))}
                    </select>
                )}
                {extraButtons}
                {reload && (
                    <button type="button" aria-label="Refresh" title="Refresh" onClick={reload}>
                        <RefreshCw size={15} />
                    </button>
                )}
                {onCreate && (
                    <button type="button" className="primary" onClick={onCreate}>
                        <Plus size={15} /> New {itemName}
                    </button>
                )}
            </Bar>
            {shown.length === 0 ? (
                <Empty>{items.length === 0 ? `There are no ${itemName}s yet.` : "Nothing matches."}</Empty>
            ) : (
                <Grid>
                    {shown.slice(at * CARDS_PER_PAGE, (at + 1) * CARDS_PER_PAGE).map(({ item, view }) => (
                        <Card key={keyOf(item)} $color={view.color} $selected={chosenKeys.has(keyOf(item))} aria-label={view.title}>
                            {selection ? <label>{content(item, view)}</label> : content(item, view)}
                            <CardActions>
                                {(view.details || view.moreActions) && <DetailsSection details={view.details ?? []}>{view.moreActions}</DetailsSection>}
                                {view.actions && <footer>{view.actions}</footer>}
                            </CardActions>
                        </Card>
                    ))}
                </Grid>
            )}
            {pages > 1 && (
                <Bar style={{ justifyContent: "center" }}>
                    <button type="button" aria-label="Previous page" disabled={at === 0} onClick={() => setPage(at - 1)}>
                        <ChevronLeft size={15} />
                    </button>
                    <span>
                        Page {at + 1} of {pages}
                    </span>
                    <button type="button" aria-label="Next page" disabled={at === pages - 1} onClick={() => setPage(at + 1)}>
                        <ChevronRight size={15} />
                    </button>
                </Bar>
            )}
        </Page>
    );
};

export default CardList;
