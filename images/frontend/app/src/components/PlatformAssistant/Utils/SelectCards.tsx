// To choose one or several of a list, as cards: the users of a new group, the asset or the sensor to see...
import { SyntheticEvent, useState } from "react";
import styled from "styled-components";
import FormButtons from "../../Tools/FormButtons";
import FormTitle from "../../Tools/FormTitle";
import { FormCard, scrollbarStyle } from "../../Tools/FormTools";
import CardList, { CardFilter, CardSort, CardView } from "./CardList";

const Scroll = styled.div`
    flex: 1 1 auto;
    min-height: 0;
    overflow: auto;
    ${scrollbarStyle}
`;

interface SelectCardsProps<T> {
    title: string;
    items: T[];
    keyOf: (item: T) => string | number;
    card: (item: T) => CardView;
    sorts: CardSort<T>[];
    filters?: CardFilter<T>[];
    itemName: string;
    multiple?: boolean;
    // the one chosen before
    initial?: T;
    onAccept: (selected: T[]) => void;
    onCancel: () => void;
}

const SelectCards = <T,>({ title, multiple = false, initial, onAccept, onCancel, ...list }: SelectCardsProps<T>) => {
    const [selected, setSelected] = useState<T[]>(initial ? [initial] : []);
    const submit = (e: SyntheticEvent) => {
        e.preventDefault();
        onAccept(selected);
    };
    return (
        <>
            <FormTitle>{title}</FormTitle>
            <FormCard>
                <form onSubmit={submit}>
                    <Scroll>
                        <CardList {...list} selection={{ multiple, selected, onChange: setSelected }} />
                    </Scroll>
                    <FormButtons
                        onCancel={(e) => {
                            e.preventDefault();
                            onCancel();
                        }}
                        isValid={selected.length !== 0}
                        isSubmitting={false}
                        submitLabel="Accept"
                    />
                </form>
            </FormCard>
        </>
    );
};

export default SelectCards;
