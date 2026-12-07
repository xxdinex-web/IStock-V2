import Link from "next/link";
import { SearchableSelect } from "@/components/ui/searchable-select";

type FilterOption = {
  label: string;
  value: string;
};

type Props = {
  search?: string;
  filter?: string;
  filterLabel?: string;
  filterOptions?: FilterOption[];
  filter2?: string;
  filter2Label?: string;
  filterOptions2?: FilterOption[];
  filter3?: string;
  filter3Label?: string;
  filterOptions3?: FilterOption[];
  placeholder?: string;
  view?: "list" | "grid";
  /** Adds a "From"/"To" date pair to the same search form (e.g. filtering a list by a
   * date field) — submitted and preserved across the List/Grid toggle alongside search. */
  dateRange?: { from?: string; to?: string };
  /** Extra query values to keep when the form is submitted (e.g. a page-level selection). */
  preserve?: Record<string, string>;
};

export function ListControls({
  search = "",
  filter = "",
  filterLabel,
  filterOptions = [],
  filter2 = "",
  filter2Label,
  filterOptions2 = [],
  filter3 = "",
  filter3Label,
  filterOptions3 = [],
  placeholder = "Search",
  view = "list",
  dateRange,
  preserve = {},
}: Props) {
  const kept = Object.entries(preserve).filter(([, value]) => value);
  const query = new URLSearchParams(kept);
  if (search) query.set("search", search);
  if (filter) query.set("filter", filter);
  if (filter2) query.set("filter2", filter2);
  if (filter3) query.set("filter3", filter3);
  if (dateRange?.from) query.set("from", dateRange.from);
  if (dateRange?.to) query.set("to", dateRange.to);

  const listQuery = new URLSearchParams(query);
  listQuery.set("view", "list");
  const gridQuery = new URLSearchParams(query);
  gridQuery.set("view", "grid");

  return (
    <form method="get" className="mb-4 flex flex-col gap-2 rounded-xl border border-slate-200 bg-white/70 p-3 sm:flex-row sm:items-center">
      {kept.map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
      {view === "grid" ? <input type="hidden" name="view" value="grid" /> : null}
      <input
        name="search"
        defaultValue={search}
        placeholder={placeholder}
        className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
      />
      {filterOptions.length ? (
        <SearchableSelect name="filter" defaultValue={filter} aria-label={filterLabel || "Filter"} placeholder={filterLabel || "All"} options={filterOptions} />
      ) : null}
      {filterOptions2.length ? (
        <SearchableSelect name="filter2" defaultValue={filter2} aria-label={filter2Label || "Filter"} placeholder={filter2Label || "All"} options={filterOptions2} />
      ) : null}
      {filterOptions3.length ? (
        <SearchableSelect name="filter3" defaultValue={filter3} aria-label={filter3Label || "Filter"} placeholder={filter3Label || "All"} options={filterOptions3} />
      ) : null}
      {dateRange ? (
        <div className="grid grid-cols-2 gap-1.5 text-sm text-slate-700 sm:flex sm:shrink-0 sm:items-center">
          <label className="flex min-w-0 items-center gap-1">
            From
            <input type="date" name="from" defaultValue={dateRange.from} className="w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm" />
          </label>
          <label className="flex min-w-0 items-center gap-1">
            To
            <input type="date" name="to" defaultValue={dateRange.to} className="w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm" />
          </label>
        </div>
      ) : null}
      <button className="btn btn-md btn-primary">Apply</button>
      <div className="flex shrink-0 rounded-lg border border-slate-300 bg-white p-1 text-sm">
        <Link href={`?${listQuery.toString()}`} className={`flex-1 rounded-md px-4 py-2 text-center transition sm:flex-none sm:px-3 sm:py-1 ${view === "list" ? "bg-slate-900 text-white" : "text-slate-700 hover:bg-slate-100"}`}>
          List
        </Link>
        <Link href={`?${gridQuery.toString()}`} className={`flex-1 rounded-md px-4 py-2 text-center transition sm:flex-none sm:px-3 sm:py-1 ${view === "grid" ? "bg-slate-900 text-white" : "text-slate-700 hover:bg-slate-100"}`}>
          Grid
        </Link>
      </div>
    </form>
  );
}
