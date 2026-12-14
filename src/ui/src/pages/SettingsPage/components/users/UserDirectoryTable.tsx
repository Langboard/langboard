import Button from "@/components/base/Button";
import Input from "@/components/base/Input";
import { type TDataTableColumn } from "@/components/base/DataTable/types";
import { cn } from "@/core/utils/ComponentUtils";
import { type ColumnDef, type Updater, flexRender, getCoreRowModel, useReactTable } from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { User } from "@/core/models";

interface Props {
    rows: User.TModel[];
    columns: TDataTableColumn<User.TModel>[];
    page: number;
    pageSize: number;
    total: number;
    loading: boolean;
    error: boolean;
    search: string;
    filters: Record<string, string>;
    sort: { key: string; direction: "asc" | "desc" };
    onPage: (page: number, size: number) => void;
    onSearch: (value: string) => void;
    onFilter: (key: string, value: string) => void;
    onSort: (key: string, direction: "asc" | "desc") => void;
}

export default function UserDirectoryTable({
    rows,
    columns,
    page,
    pageSize,
    total,
    loading,
    error,
    search,
    filters,
    sort,
    onPage,
    onSearch,
    onFilter,
    onSort,
}: Props) {
    const [t] = useTranslation();
    const [searchInput, setSearchInput] = useState(search);
    useEffect(() => setSearchInput(search), [search]);
    useEffect(() => {
        if (searchInput === search) return;
        const timer = setTimeout(() => onSearch(searchInput.trim()), 350);
        return () => clearTimeout(timer);
    }, [onSearch, search, searchInput]);

    const definitions = useMemo<ColumnDef<User.TModel>[]>(
        () =>
            columns.map((column) => ({
                id: String(column.key),
                accessorFn: (row) => row[column.key],
                enableSorting: column.sortable === true,
                sortDescFirst: false,
                header: () => (typeof column.header === "function" ? column.header(rows) : column.header),
                cell: ({ row, getValue }) =>
                    column.render ? column.render({ row: row.original, value: getValue(), allRows: rows }) : String(getValue() ?? ""),
            })),
        [columns, rows]
    );

    const table = useReactTable({
        columns: definitions,
        data: rows,
        rowCount: total,
        getRowId: (row) => row.uid,
        getCoreRowModel: getCoreRowModel(),
        manualPagination: true,
        manualSorting: true,
        enableSortingRemoval: true,
        state: {
            pagination: { pageIndex: page - 1, pageSize },
            sorting: sort.key ? [{ id: sort.key, desc: sort.direction === "desc" }] : [],
        },
        onSortingChange: (updater) => {
            const previous = sort.key ? [{ id: sort.key, desc: sort.direction === "desc" }] : [];
            const [next] = typeof updater === "function" ? updater(previous) : updater;
            onSort(next?.id ?? "", next?.desc ? "desc" : "asc");
        },
        onPaginationChange: (updater: Updater<{ pageIndex: number; pageSize: number }>) => {
            const previous = { pageIndex: page - 1, pageSize };
            const next = typeof updater === "function" ? updater(previous) : updater;
            onPage(next.pageIndex + 1, next.pageSize);
        },
    });
    const pageCount = Math.max(1, table.getPageCount());
    const start = total ? (page - 1) * pageSize + 1 : 0;
    const end = Math.min(total, page * pageSize);

    return (
        <section aria-label={t("settings.Users")} className="space-y-3">
            <div className="flex justify-end">
                <Input
                    type="search"
                    className="w-full sm:max-w-sm"
                    maxLength={200}
                    aria-label={t("datatable.Search...")}
                    placeholder={t("datatable.Search...")}
                    value={searchInput}
                    onChange={(event) => setSearchInput(event.target.value)}
                />
            </div>
            <div className="overflow-x-auto rounded-md border" tabIndex={0} aria-label={t("settings.Users")}>
                <table className="w-full min-w-[1500px] table-fixed text-sm">
                    <thead className="border-b bg-muted/40">
                        {table.getHeaderGroups().map((group) => (
                            <tr key={group.id}>
                                {group.headers.map((header, index) => {
                                    const column = columns[index];
                                    const sorted = header.column.getIsSorted();
                                    const SortIcon = sorted === "asc" ? ArrowUp : sorted === "desc" ? ArrowDown : ArrowUpDown;
                                    return (
                                        <th
                                            key={header.id}
                                            scope="col"
                                            aria-sort={
                                                sorted === "asc"
                                                    ? "ascending"
                                                    : sorted === "desc"
                                                      ? "descending"
                                                      : header.column.getCanSort()
                                                        ? "none"
                                                        : undefined
                                            }
                                            className={cn(
                                                "px-3 py-3 align-top font-medium",
                                                column.width,
                                                column.align === "center" ? "text-center" : "text-left"
                                            )}
                                        >
                                            {header.column.getCanSort() ? (
                                                <button
                                                    type="button"
                                                    className="inline-flex items-center gap-1.5 rounded text-left focus-visible:outline-ring"
                                                    onClick={header.column.getToggleSortingHandler()}
                                                >
                                                    {flexRender(header.column.columnDef.header, header.getContext())}
                                                    <SortIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                                                </button>
                                            ) : (
                                                flexRender(header.column.columnDef.header, header.getContext())
                                            )}
                                            {column.filterable && typeof column.header === "string" && (
                                                <ColumnFilter
                                                    label={column.header}
                                                    value={filters[header.column.id] ?? ""}
                                                    onApply={(value) => onFilter(header.column.id, value)}
                                                />
                                            )}
                                        </th>
                                    );
                                })}
                            </tr>
                        ))}
                    </thead>
                    <tbody className="divide-y">
                        {table.getRowModel().rows.map((row) => (
                            <tr key={row.id} className="hover:bg-muted/30">
                                {row.getVisibleCells().map((cell, index) => (
                                    <td
                                        key={cell.id}
                                        className={cn(
                                            "px-3 py-3 align-middle [overflow-wrap:anywhere]",
                                            columns[index].align === "center" && "text-center"
                                        )}
                                    >
                                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                                    </td>
                                ))}
                            </tr>
                        ))}
                        {!rows.length && (
                            <tr>
                                <td className="p-8 text-center text-muted-foreground" colSpan={columns.length}>
                                    {t(loading ? "common.Loading..." : error ? "settings.User list failed" : "datatable.No data available")}
                                </td>
                            </tr>
                        )}
                    </tbody>
                </table>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 py-2">
                <span role="status" className="text-sm text-muted-foreground">
                    {t("datatable.Showing {start} to {end} of {total} results", { start, end, total })}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                    <label className="flex items-center gap-2 text-sm">
                        {t("datatable.Rows per page")}
                        <select
                            className="rounded-md border bg-background px-2 py-1"
                            value={pageSize}
                            disabled={loading}
                            onChange={(event) => onPage(1, Number(event.target.value))}
                        >
                            {[15, 25, 50, 100].map((size) => (
                                <option key={size}>{size}</option>
                            ))}
                        </select>
                    </label>
                    <Button variant="outline" size="sm" disabled={loading || !table.getCanPreviousPage()} onClick={() => table.previousPage()}>
                        {t("datatable.Previous Page")}
                    </Button>
                    <span className="min-w-12 text-center text-sm tabular-nums">
                        {page} / {pageCount}
                    </span>
                    <Button variant="outline" size="sm" disabled={loading || !table.getCanNextPage()} onClick={() => table.nextPage()}>
                        {t("datatable.Next Page")}
                    </Button>
                </div>
            </div>
        </section>
    );
}

function ColumnFilter({ label, value, onApply }: { label: string; value: string; onApply: (value: string) => void }) {
    const [t] = useTranslation();
    const [input, setInput] = useState(value);
    useEffect(() => setInput(value), [value]);
    return (
        <form
            className="mt-2 flex gap-1"
            onSubmit={(event) => {
                event.preventDefault();
                onApply(input.trim());
            }}
        >
            <Input
                aria-label={`${label} · ${t("datatable.Search...")}`}
                value={input}
                maxLength={200}
                onChange={(event) => setInput(event.target.value)}
                className="h-7 min-w-0"
            />
            <Button type="submit" size="sm" variant="outline" className="h-7 px-2" aria-label={`${label} · ${t("common.Apply filters")}`}>
                {t("common.Apply filters")}
            </Button>
        </form>
    );
}
