"use client";

import { useRef, useState } from "react";
import { FolderOpen, Loader2, Plus, X } from "lucide-react";
import { GroupForm } from "@/components/money-sent/group-form";
import { Modal, modalButton, modalField } from "@/components/ui/modal";
import type { createMoneyGroup, GroupPick, listMoneyGroups } from "@/lib/money-transfer-actions";
import { addDays, addMonths, isDay } from "@/lib/money-transfers";

/**
 * A form field that chooses one group in a popup: the latest groups, a search for the rest and,
 * when `create` is given, a new one. Submits the group's id as `name`.
 */
export function GroupPicker({
  name,
  list,
  create,
  initial = null,
  dayFields = [],
  emptyLabel = "No group",
}: {
  name: string;
  list: typeof listMoneyGroups;
  create?: typeof createMoneyGroup;
  initial?: { id: string; name: string } | null;
  /** Date inputs of the same form: only groups whose period covers them can be chosen. */
  dayFields?: string[];
  emptyLabel?: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [chosen, setChosen] = useState(initial);
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [days, setDays] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [groups, setGroups] = useState<GroupPick[]>([]);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load(term: string, forDays: string[]) {
    setLoading(true);
    setError(null);
    const result = await list(term, forDays).catch(() => ({ ok: false as const, error: "The connection was lost — try again." }));
    setLoading(false);
    if (!result.ok) return setError(result.error);
    setGroups(result.groups);
    setMore(result.more);
    // Nothing to choose from: go straight to making one.
    if (create && !term && !result.groups.length) setCreating(true);
  }

  function start() {
    const form = inputRef.current?.form;
    const typed = dayFields
      .map((field) => (form?.elements.namedItem(field) as HTMLInputElement | null)?.value)
      .filter(isDay)
      .sort();
    setDays(typed);
    setSearch("");
    setGroups([]);
    setMore(false);
    setCreating(false);
    setOpen(true);
    void load("", typed);
  }

  function choose(group: { id: string; name: string } | null) {
    setChosen(group);
    setOpen(false);
  }

  const covers = Array.from(new Set(days)).join(" and ");
  // A new group starts out as the whole month (or months) of the record.
  const monthStart = days.length ? `${days[0].slice(0, 7)}-01` : "";
  const monthEnd = days.length ? addDays(addMonths(`${days[days.length - 1].slice(0, 7)}-01`, 1), -1) : "";

  return (
    <div className="flex min-w-0 gap-1.5">
      <input ref={inputRef} type="hidden" name={name} value={chosen?.id ?? ""} />
      <button type="button" onClick={start} aria-label={`Choose group: ${chosen?.name ?? emptyLabel}`} className="btn btn-md btn-secondary min-w-0 flex-1 justify-start">
        <FolderOpen /> <span className="truncate">{chosen?.name ?? emptyLabel}</span>
      </button>
      {chosen ? (
        <button type="button" onClick={() => setChosen(null)} aria-label="Clear group" title="Clear group" className="btn btn-md btn-secondary shrink-0">
          <X />
        </button>
      ) : null}
      {open ? (
        <Modal
          title={creating ? "New group" : "Choose a group"}
          subtitle={covers ? `For ${covers}` : undefined}
          icon={<FolderOpen className="size-4" />}
          busy={busy}
          onClose={() => setOpen(false)}
          footer={
            <>
              <button type="button" onClick={() => setOpen(false)} disabled={busy} className={modalButton.secondary}>
                Cancel
              </button>
              {create && !loading && (!creating || groups.length) ? (
                <button type="button" onClick={() => setCreating(!creating)} disabled={busy} className={modalButton.secondary}>
                  {creating ? null : <Plus className="size-4" />} {creating ? "Choose an existing group" : "New group"}
                </button>
              ) : null}
            </>
          }
        >
          {creating && create ? (
            <div className="grid gap-3">
              {!groups.length && !search ? <p className="text-sm text-slate-600">{covers ? `No group covers ${covers} yet. Create one here.` : "No groups yet. Create one here."}</p> : null}
              <GroupForm action={create} from={monthStart} to={monthEnd} onCreated={choose} onBusy={setBusy} />
            </div>
          ) : (
            <div className="grid gap-3">
              {covers ? <p className="text-sm text-slate-600">Only groups whose period covers {covers} are listed.</p> : null}
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  event.stopPropagation(); // React would pass it on to the form this field is in
                  void load(search.trim(), days);
                }}
                className="flex gap-2"
              >
                <input value={search} onChange={(event) => setSearch(event.target.value)} aria-label="Search groups" placeholder="Group name or note" className={modalField.input} />
                <button disabled={loading} className="btn btn-md btn-secondary">
                  Search
                </button>
              </form>
              {loading ? (
                <p className="flex items-center gap-2 py-3 text-sm text-slate-500">
                  <Loader2 className="size-4 animate-spin" /> Loading…
                </p>
              ) : (
                <ul className="grid gap-1.5" data-testid="group-options">
                  {groups.map((group) => (
                    <li key={group.id}>
                      <button type="button" onClick={() => choose(group)} aria-pressed={group.id === chosen?.id} className={`w-full rounded-lg border px-3 py-2 text-left text-sm hover:border-slate-400 ${group.id === chosen?.id ? "border-slate-400 bg-slate-50" : "border-slate-200"}`}>
                        <span className="block break-words font-medium text-slate-900">{group.name}</span>
                        <span className="block break-words text-xs text-slate-500">
                          {group.from} to {group.to}
                          {group.note ? ` · ${group.note}` : ""}
                        </span>
                      </button>
                    </li>
                  ))}
                  {!groups.length && !error ? <li className="text-sm text-slate-500">No groups found.</li> : null}
                </ul>
              )}
              {more && !loading ? <p className="text-xs text-slate-500">Showing the latest {groups.length}. Search to find others.</p> : null}
              {error ? <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p> : null}
            </div>
          )}
        </Modal>
      ) : null}
    </div>
  );
}
