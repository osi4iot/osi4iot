import { FC, ReactNode, useMemo, useState } from "react";
import { useTable } from "@tanstack/react-table";
import styled from "styled-components";
import { FaSearch, FaRedo } from "react-icons/fa";
import {
    Column,
    LegacyFilterProps,
    hiddenColumnsVisibility,
    isClickInsideFormControl,
    platformTableFeatures,
    platformTableOptions,
    renderColumnFilter,
    useDebouncedCallback,
    useLegacyColumns,
    useResetPageOnSortOrFilter,
} from "./platformTable";
import { tableBodyCss, tableContainerCss, tableToolbarCss, paginationCss, globalSearchCss, cellLabel } from "./responsiveTable";

interface TableStylesProps {
    columnsWidth: string[];
    columnsMaxWidth: string[];
}

const TableStyles = styled.div<TableStylesProps>`
    padding: 1rem;
    background-color: #202226;

    table {
        font-size: 14px;
        border-collapse: collapse;
        border-spacing: 0;
        background-color: #202226;

        tr {
            &:nth-child(even) {
                td {
                    background-color: #202226;
                }
            }

            &:nth-child(odd) {
                td {
                    background-color: #0c0d0f;
                }
            }
        }

        th,
        td {
            font-weight: 100;
            margin: 0;
            padding: 10px;
            text-align: left;
            vertical-align: top;
        }

        tr td:nth-child(1),
        th td:nth-child(1) {
            width: ${(props) => props.columnsWidth[0]};
            min-width: ${(props) => props.columnsWidth[0]};
            max-width: ${(props) => props.columnsMaxWidth[0]};
            word-wrap: break-word;
        }

        tr td:nth-child(2),
        th td:nth-child(2) {
            width: ${(props) => props.columnsWidth[1]};
            min-width: ${(props) => props.columnsWidth[1]};
            max-width: ${(props) => props.columnsMaxWidth[1]};
            word-wrap: break-word;
        }

        tr td:nth-child(3),
        th td:nth-child(3) {
            width: ${(props) => props.columnsWidth[2]};
            min-width: ${(props) => props.columnsWidth[2]};
            max-width: ${(props) => props.columnsMaxWidth[2]};
            word-wrap: break-word;
        }

        tr td:nth-child(4),
        th td:nth-child(4) {
            width: ${(props) => props.columnsWidth[3]};
            min-width: ${(props) => props.columnsWidth[3]};
            max-width: ${(props) => props.columnsMaxWidth[3]};
            word-wrap: break-word;
        }

        tr td:nth-child(5),
        th td:nth-child(5) {
            width: ${(props) => props.columnsWidth[4]};
            min-width: ${(props) => props.columnsWidth[4]};
            max-width: ${(props) => props.columnsMaxWidth[4]};
            word-wrap: break-word;
        }

        tr td:nth-child(6),
        th td:nth-child(6) {
            width: ${(props) => props.columnsWidth[5]};
            min-width: ${(props) => props.columnsWidth[5]};
            max-width: ${(props) => props.columnsMaxWidth[5]};
            word-wrap: break-word;
        }

        tr td:nth-child(7),
        th td:nth-child(7) {
            width: ${(props) => props.columnsWidth[6]};
            min-width: ${(props) => props.columnsWidth[6]};
            max-width: ${(props) => props.columnsMaxWidth[6]};
            word-wrap: break-word;
        }

        tr td:nth-child(8),
        th td:nth-child(8) {
            width: ${(props) => props.columnsWidth[7]};
            min-width: ${(props) => props.columnsWidth[7]};
            max-width: ${(props) => props.columnsMaxWidth[7]};
            word-wrap: break-word;
        }

        tr td:nth-child(9),
        th td:nth-child(9) {
            width: ${(props) => props.columnsWidth[8]};
            min-width: ${(props) => props.columnsWidth[8]};
            max-width: ${(props) => props.columnsMaxWidth[8]};
            word-wrap: break-word;
        }

        tr td:nth-child(10),
        th td:nth-child(10) {
            width: ${(props) => props.columnsWidth[9]};
            min-width: ${(props) => props.columnsWidth[9]};
            max-width: ${(props) => props.columnsMaxWidth[9]};
            word-wrap: break-word;
        }

        tr td:nth-child(11),
        th td:nth-child(11) {
            width: ${(props) => props.columnsWidth[10]};
            min-width: ${(props) => props.columnsWidth[10]};
            max-width: ${(props) => props.columnsMaxWidth[10]};
            word-wrap: break-word;
        }
    }

    ${tableBodyCss}
`;

const TableContainer = styled.div`
    margin-top: 40px;
    padding: 10px;
    display: flex;
    flex-direction: column;
    justify-content: flex-start;
    align-items: center;
    background-color: #202226;
    margin-left: auto;
    margin-right: auto;

    ${tableContainerCss}
`;

const TableOptionsContainer = styled.div`
    display: flex;
    flex-direction: row;
    justify-content: space-between;
    align-items: center;
    background-color: #202226;
    width: 100%;
    margin-bottom: 10px;
    padding-right: 20px;

    ${tableToolbarCss}
`;

const Pagination = styled.div`
    margin-left: 18px;
    margin-right: 20px;
    background-color: #202226;
    display: flex;
    justify-content: flex-start;
    align-items: center;

    & span input,
    & select {
        font-size: 15px;
        background-color: #0c0d0f;
        border: 2px solid #2c3235;
        padding: 3px;
        margin-left: 2px;
        margin-right: 4px;
        color: white;
        width: 100px;

        &:focus {
            outline: none;
            box-shadow:
                rgb(20 22 25) 0px 0px 0px 2px,
                rgb(31 96 196) 0px 0px 0px 4px;
        }
    }

    & span input {
        height: 30px;
    }

    & button {
        margin: 0px 1px;

        &:hover {
            cursor: pointer;
        }
    }

    ${paginationCss}
`;

const StyledFaRedo = styled(FaRedo as any)`
    color: white;
`;

const ReloadContainer = styled.div`
    margin-left: 10px;
    border: 1px solid #202226;
    padding: 3px;
    display: inline-flex;
    justify-content: center;
    align-items: center;

    &:hover {
        border: 1px solid white;
        cursor: pointer;
    }
`;

const NewComponentButton = styled.button`
    margin-left: 30px;
    background-color: #3274d9;
    padding: 10px;
    color: white;
    border: 1px solid #2c3235;
    border-radius: 10px;
    outline: none;
    cursor: pointer;
    box-shadow: 0 5px #173b70;

    &:hover {
        background-color: #2461c0;
    }

    &:active {
        background-color: #2461c0;
        box-shadow: 0 2px #173b70;
        transform: translateY(4px);
    }
`;

interface ToggleHistoryButtonProps {
    active: boolean;
}

const ToggleHistoryButton = styled.button<ToggleHistoryButtonProps>`
    margin-left: 30px;
    background-color: ${(props) => (props.active ? "#3274d9" : "transparent")};
    padding: 10px;
    color: ${(props) => (props.active ? "white" : "#3274d9")};
    border: 1px solid #3274d9;
    border-radius: 10px;
    outline: none;
    cursor: pointer;
    box-shadow: ${(props) => (props.active ? "0 5px #173b70" : "none")};
    transition:
        background-color 0.15s ease,
        color 0.15s ease;

    &:hover {
        background-color: #2461c0;
        color: white;
    }

    &:active {
        background-color: #2461c0;
        box-shadow: 0 2px #173b70;
        transform: translateY(4px);
    }
`;

const SearchColumn = styled.div`
    background-color: #202226;

    & input {
        font-size: 14px;
        background-color: #0c0d0f;
        border: 2px solid #2c3235;
        margin-top: 3px;
        padding: 3px 3px 3px 20px;
        color: white;

        &:focus {
            outline: none;
            box-shadow:
                rgb(20 22 25) 0px 0px 0px 2px,
                rgb(31 96 196) 0px 0px 0px 4px;
        }
    }
`;

const ArrowIcon = styled.span`
    font-size: 14px;
    background-color: #202226;
    color: #3274d9;
    margin-left: 5px;
`;

const HeaderContainer = styled.div`
    background-color: #202226;
    display: flex;
    flex-direction: column;
`;

const HeaderTtileContainer = styled.div`
    background-color: #202226;
    display: flex;
    justify-content: flex-start;
    align-items: center;
`;

const SearchContainer = styled.div`
    background-color: #202226;
    position: relative;
`;

const SearchIcon = styled(FaSearch as any)`
    position: absolute;
    top: 10px;
    left: 5px;
    font-size: 12px;
    color: #3274d9;
    background-color: #0c0d0f;
`;

const GlobalSearchIcon = styled(FaSearch as any)`
    position: absolute;
    top: 8px;
    left: 8px;
    font-size: 12px;
    color: #3274d9;
    background-color: #0c0d0f;
`;

const SearchGlobal = styled.div`
    margin-left: 30px;
    background-color: #202226;
    width: 250px;

    & input {
        font-size: 15px;
        background-color: #0c0d0f;
        border: 2px solid #2c3235;
        padding: 3px 3px 3px 20px;
        margin-left: 2px;
        color: white;
        width: 100%;

        &:focus {
            outline: none;
            box-shadow:
                rgb(20 22 25) 0px 0px 0px 2px,
                rgb(31 96 196) 0px 0px 0px 4px;
        }
    }

    ${globalSearchCss}
`;

interface GlobalFilterProps {
    globalFilter: any;
    setGlobalFilter: (value: any) => void;
}

const GlobalFilter = ({ globalFilter, setGlobalFilter }: GlobalFilterProps) => {
    const [value, setValue] = useState(globalFilter);
    const onChange = useDebouncedCallback((value: string) => {
        setGlobalFilter(value || undefined);
    }, 200);

    return (
        <SearchContainer>
            <SearchGlobal>
                <GlobalSearchIcon />
                <input
                    value={value || ""}
                    onChange={(e) => {
                        setValue(e.target.value);
                        onChange(e.target.value);
                    }}
                    placeholder="Global search"
                />
            </SearchGlobal>
        </SearchContainer>
    );
};

const DefaultColumnFilter = ({ column: { filterValue, setFilter } }: LegacyFilterProps) => {
    return (
        <input
            value={filterValue || ""}
            onChange={(e) => {
                setFilter(e.target.value || undefined);
            }}
            placeholder={`Search`}
            style={{ width: "100%" }}
        />
    );
};

const hiddenColumnCondition = (col: any) => {
    const condition =
        col.accessor === "geoJsonData" ||
        col.accessor === "outerBounds" ||
        col.accessor === "gltfData" ||
        col.accessor === "dashboardId" ||
        col.Header === "Building_Id" ||
        col.Header === "featureIndex" ||
        col.Header === "gltfFileName" ||
        col.Header === "gltfFileLastModifDateString" ||
        col.Header === "femSimDataFileName" ||
        col.Header === "femSimDataFileLastModifDateString" ||
        col.Header === "maxNumResFemFiles" ||
        col.Header === "digitalTwinSimulationFormat" ||
        col.Header === "telegramInvitationLink" ||
        col.Header === "telegramChatId" ||
        col.Header === "dashboardUrl";

    return condition;
};

type TableProps<T extends object> = {
    dataTable: T[];
    columnsTable: Column<T>[];
    componentName: string;
    reloadTable?: () => void;
    createComponent?: () => void;
    // more buttons after "New …" (Load template (.zip) of the asset templates)
    extraButtons?: ReactNode;
};

const TableWithPagination: FC<TableProps<any>> = ({
    dataTable,
    columnsTable,
    componentName,
    reloadTable,
    createComponent,
    extraButtons,
}) => {
    const columns = useLegacyColumns(columnsTable);
    const data = useMemo(() => dataTable, [dataTable]);

    // ── History toggle (only active when componentName === "S3 folder") ──────
    const [showHistory, setShowHistory] = useState(false);

    const filteredData = useMemo(() => {
        if (componentName !== "S3 folder" || showHistory) return data;
        return data.filter((row) => row.isCurrent === "Yes");
    }, [data, componentName, showHistory]);
    // ─────────────────────────────────────────────────────────────────────────

    const columnsWidth = columnsTable.map((column) => {
        const accessor = column.accessor as string;
        const headerName = column.Header as string;
        if (typeof column.Header !== "function") {
            if (headerName.slice(-2) === "Id") return "100px";
            else if (headerName === "Floor number") return "120px";
            else if (headerName === "Predefined") return "100px";
            else if (accessor === "S3 storage") return "100px";
            else if (accessor === "dashboardRefreshString") return "100px";
            else if (accessor === "dashboardTimeWindow") return "110px";
            else if (accessor === "topicRef") return "120px";
            else if (accessor === "topicId") return "120px";
            else if (accessor === "sensorRef") return "120px";
            else if (headerName === "ML library") return "120px";
            else if (accessor === "version") return "110px";
            else if (accessor === "parquetTotalMBytes") return "110px";
            else return "auto";
        } else return "auto";
    });

    const columnsMaxWidth = columnsTable.map((column) => {
        const headerName = column.Header as string;
        const accessor = column.accessor as string;
        if (typeof column.Header !== "function") {
            if (headerName === "Payload format") return "450px";
            else if (headerName === "Refresh tokens") return "1200px";
            else if (headerName === "Timestamp") return "400px";
            else if (headerName === "Floor number") return "120px";
            else if (headerName === "Predefined") return "100px";
            else if (headerName === "S3 storage") return "100px";
            else if (accessor === "dashboardRefreshString") return "100px";
            else if (accessor === "dashboardTimeWindow") return "110px";
            else if (accessor === "topicRef") return "120px";
            else if (accessor === "topicId") return "120px";
            else if (accessor === "sensorRef") return "120px";
            else if (headerName === "ML library") return "120px";
            else return "auto";
        } else return "auto";
    });

    const handleClick = () => {
        if (createComponent) createComponent();
    };

    const [initialState] = useState(() => ({
        pagination: { pageIndex: 0, pageSize: 10 },
        columnVisibility: hiddenColumnsVisibility(columnsTable, hiddenColumnCondition),
    }));

    const table = useTable({
        features: platformTableFeatures,
        ...platformTableOptions,
        columns,
        data: filteredData,
        initialState,
    });
    useResetPageOnSortOrFilter(table);

    const { globalFilter } = table.state;
    const { pageIndex, pageSize } = table.state.pagination;
    const pageCount = table.getPageCount();
    const canPreviousPage = table.getCanPreviousPage();
    const canNextPage = table.getCanNextPage();

    const gotoPage = (page: number) => {
        if (page >= 0 && page < pageCount) table.setPageIndex(page);
    };

    return (
        <TableContainer>
            <TableOptionsContainer>
                <Pagination>
                    <button onClick={() => gotoPage(0)} disabled={!canPreviousPage}>
                        {"<<"}
                    </button>{" "}
                    <button onClick={() => table.previousPage()} disabled={!canPreviousPage}>
                        {"<"}
                    </button>{" "}
                    <button onClick={() => table.nextPage()} disabled={!canNextPage}>
                        {">"}
                    </button>{" "}
                    <button onClick={() => gotoPage(pageCount - 1)} disabled={!canNextPage}>
                        {">>"}
                    </button>{" "}
                    <span>
                        Page{" "}
                        <strong>
                            {pageIndex + 1} of {pageCount}
                        </strong>{" "}
                    </span>
                    <span>
                        | Go to page:{" "}
                        <input
                            type="number"
                            defaultValue={pageIndex + 1}
                            min={1}
                            max={pageCount}
                            onChange={(e) => {
                                const page = e.target.value ? Number(e.target.value) - 1 : 0;
                                gotoPage(page);
                            }}
                        />
                    </span>{" "}
                    <select
                        value={pageSize}
                        onChange={(e) => {
                            table.setPageSize(Number(e.target.value));
                        }}
                    >
                        {[10, 15, 20, 25, 30, 35, 40, 45, 50].map((pageSize) => (
                            <option key={pageSize} value={pageSize} style={{ fontSize: "15px" }}>
                                Show {pageSize}
                            </option>
                        ))}
                    </select>
                    <ReloadContainer onClick={reloadTable}>
                        <StyledFaRedo />
                    </ReloadContainer>
                </Pagination>
                <GlobalFilter globalFilter={globalFilter} setGlobalFilter={(value) => table.setGlobalFilter(value)} />
                {componentName === "S3 folder" && (
                    <ToggleHistoryButton active={showHistory} onClick={() => setShowHistory((prev) => !prev)}>
                        {showHistory ? "Hide history" : "Show history"}
                    </ToggleHistoryButton>
                )}
                {componentName !== "" && (
                    <NewComponentButton onClick={handleClick}>New {componentName}</NewComponentButton>
                )}
                {extraButtons}
            </TableOptionsContainer>
            <TableStyles columnsWidth={columnsWidth} columnsMaxWidth={columnsMaxWidth}>
                <table role="table">
                    <thead>
                        {table.getHeaderGroups().map((headerGroup) => (
                            <tr key={headerGroup.id} role="row">
                                {headerGroup.headers.map((header) => {
                                    const column = header.column;
                                    const canSort = column.getCanSort();
                                    const toggleSorting = column.getToggleSortingHandler();
                                    const isSorted = column.getIsSorted();
                                    return (
                                        <th
                                            key={header.id}
                                            colSpan={header.colSpan}
                                            role="columnheader"
                                            title={canSort ? "Toggle SortBy" : undefined}
                                            style={canSort ? { cursor: "pointer" } : undefined}
                                            onClick={(e) => {
                                                if (toggleSorting && !isClickInsideFormControl(e)) toggleSorting(e);
                                            }}
                                        >
                                            <HeaderContainer>
                                                <HeaderTtileContainer>
                                                    {header.isPlaceholder ? null : <table.FlexRender header={header} />}
                                                    <ArrowIcon>
                                                        {isSorted ? (isSorted === "desc" ? " ▼" : " ▲") : ""}
                                                    </ArrowIcon>
                                                </HeaderTtileContainer>
                                                <SearchContainer>
                                                    {column.getCanFilter() ? <SearchIcon /> : null}
                                                    <SearchColumn>
                                                        {column.getCanFilter()
                                                            ? renderColumnFilter(table, column, DefaultColumnFilter)
                                                            : null}
                                                    </SearchColumn>
                                                </SearchContainer>
                                            </HeaderContainer>
                                        </th>
                                    );
                                })}
                            </tr>
                        ))}
                    </thead>
                    <tbody role="rowgroup">
                        {table.getRowModel().rows.map((row) => (
                            <tr key={row.id} role="row">
                                {row.getVisibleCells().map((cell) => (
                                    <td key={cell.id} role="cell" data-label={cellLabel(cell)}>
                                        <table.FlexRender cell={cell} />
                                    </td>
                                ))}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </TableStyles>
        </TableContainer>
    );
};

export default TableWithPagination;
