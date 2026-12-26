import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { byText } from "./cardModel";
import SelectCards from "./SelectCards";

const items = ["Ada", "Alan", "Grace"].map((name, id) => ({ id, name }));
type Item = (typeof items)[number];
const show = (props: { multiple?: boolean; initial?: Item }) => {
    const onAccept = vi.fn();
    render(
        <SelectCards
            title="Select"
            items={items}
            keyOf={(i) => i.id}
            card={(i) => ({ title: i.name, icon: "I", color: "#ffffff" })}
            sorts={[{ label: "By name", compare: byText((i: Item) => i.name) }]}
            itemName="item"
            onAccept={onAccept}
            onCancel={vi.fn()}
            {...props}
        />,
    );
    return onAccept;
};
const submit = () => fireEvent.click(screen.getByRole("button", { name: "Submit" }));

it("chooses several, and those chosen go on so whatever is searched", () => {
    const onAccept = show({ multiple: true });
    expect(screen.getByRole("button", { name: "Submit" })).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Grace" }));
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "al" } });
    expect(screen.queryByText("Grace")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Select all" }));
    expect(screen.getByText("2 selected")).toBeTruthy();
    submit();
    expect(onAccept).toHaveBeenCalledWith([items[2], items[1]]);
});

it("chooses one, starting with the one chosen before", () => {
    const onAccept = show({ initial: items[0] });
    expect(screen.getByRole<HTMLInputElement>("radio", { name: "Ada" }).checked).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "Alan" }));
    submit();
    expect(onAccept).toHaveBeenCalledWith([items[1]]);
});
