// What was chosen is a copy of its row: when the table is read again it takes the new one, or none if it was deleted.
import { useEffect } from "react";

export const useFreshSelection = <T extends { id: Id }>(
    selected: T | null,
    setSelected: (row: T | null) => void,
    rows: T[],
    // the table was read (it is not empty for being on its way, or for an error)
    read: boolean,
    // deleted: by default, nothing is chosen
    onDeleted: () => void = () => setSelected(null),
) => {
    useEffect(() => {
        if (!selected || !read) return;
        const fresh = rows.find((row) => row.id === selected.id);
        if (!fresh) onDeleted();
        else if (JSON.stringify(fresh) !== JSON.stringify(selected)) setSelected(fresh);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [rows, read]);
};
