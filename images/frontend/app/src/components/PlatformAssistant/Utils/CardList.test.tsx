import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import CardList, { CARDS_PER_PAGE, CardFilter, CardSort } from "./CardList";
import { byText, newestFirst, serviceTags } from "./cardModel";
import DeleteIcon from "./DeleteIcon";

interface Item {
    id: Id;
    name: string;
    org: string;
    uid: string;
}
const items: Item[] = [
    { id: "1", name: "Río", org: "a", uid: "x1" },
    { id: "2", name: "Bridge", org: "b", uid: "x2" },
    { id: "3", name: "Hall", org: "a", uid: "x3" },
];
const SORTS: CardSort<Item>[] = [{ label: "By name", compare: byText((i) => i.name) }, newestFirst()];
const FILTERS: CardFilter<Item>[] = [{ label: "Org", all: "All", options: [{ value: "a", label: "A" }], matches: (i, v) => i.org === v }];
const searchText = (i: Item) => [i.uid];
const remove = vi.fn();
const card = (i: Item, index: number) => ({ title: i.name, icon: "I", color: "#ffffff", actions: <DeleteIcon rowIndex={index} action={() => remove(i.id, index)} /> });
const show = (list: Item[]) =>
    render(<CardList title="Things" items={list} keyOf={(i) => i.id} card={card} searchText={searchText} sorts={SORTS} filters={FILTERS} itemName="thing" reload={vi.fn()} />);
const titles = () => screen.queryAllByRole("heading", { level: 2 }).map((h) => h.textContent);

it("orders, searches without accents and filters", () => {
    show(items);
    expect(titles()).toEqual(["Bridge", "Hall", "Río"]);
    fireEvent.change(screen.getByLabelText("Order"), { target: { value: "1" } });
    expect(titles()).toEqual(["Hall", "Bridge", "Río"]);
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "rio" } });
    expect(titles()).toEqual(["Río"]);
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "x2" } });
    expect(titles()).toEqual(["Bridge"]);
    fireEvent.change(screen.getByLabelText("Org"), { target: { value: "a" } });
    expect(titles()).toEqual([]);
    expect(screen.getByText("Nothing matches.")).toBeTruthy();
});

it("gives the actions the index of the item, not that of the order shown", () => {
    show(items);
    fireEvent.click(within(screen.getByRole("listitem", { name: "Río" })).getByRole("button", { name: "Delete" }));
    expect(remove).toHaveBeenCalledWith("1", 0);
});

it("goes page by page and back to the first when searching", () => {
    show(Array.from({ length: CARDS_PER_PAGE + 1 }, (_, i) => ({ id: `${i}`, name: `n${i}`, org: "a", uid: "" })));
    expect(titles()).toHaveLength(CARDS_PER_PAGE);
    fireEvent.click(screen.getByLabelText("Next page"));
    expect(titles()).toEqual([`n${CARDS_PER_PAGE}`]);
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "n3" } });
    expect(titles()).toEqual(["n3"]);
});

it("tells the services that are on, and the NATS access only when limited", () => {
    expect(serviceTags({ llmEnabled: true, ragEnabled: false, natsAccessControl: "Pub & Sub" }).map((t) => t.label)).toEqual(["LLM"]);
    expect(serviceTags({ cfdEnabled: true }).map((t) => t.label)).toEqual(["CFD"]);
    expect(serviceTags({ natsAccessControl: "None" }).map((t) => t.label)).toEqual(["No NATS access"]);
});
