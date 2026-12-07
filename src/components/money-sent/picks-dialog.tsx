"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Link2, Loader2 } from "lucide-react";
import type { ActionResult } from "@/components/ui/editable-row";
import { PasswordFields } from "@/components/ui/entity-editor";
import { Modal, modalButton, modalField } from "@/components/ui/modal";
import { useSavingTransition } from "@/components/ui/saving";
import type { MoneyPick, PickTarget } from "@/lib/money-transfer-actions";

type Loaded = { ok: true; picked: MoneyPick[]; options: MoneyPick[]; more: boolean } | { ok: false; error: string };

/** Tick records to link them (or put them in a group), untick to take them out. Taking out needs the password. */
export function PicksDialog({
  target,
  title,
  subtitle,
  label,
  help,
  username,
  list,
  save,
}: {
  target: PickTarget;
  title: string;
  subtitle: string;
  label: ReactNode;
  help: string;
  username?: string;
  list: (target: PickTarget, search: string) => Promise<Loaded>;
  save: (formData: FormData) => Promise<ActionResult>;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [picked, setPicked] = useState<MoneyPick[]>([]);
  const [options, setOptions] = useState<MoneyPick[]>([]);
  const [more, setMore] = useState(false);
  const [search, setSearch] = useState("");
  // Kept as whole rows, so something ticked stays visible after another search.
  const [added, setAdded] = useState<MoneyPick[]>([]);
  const [removed, setRemoved] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, startSaving] = useSavingTransition();
  const formId = `picks-${target.owner}-${target.id}-${target.pick}`;

  async function load(term: string) {
    setLoading(true);
    setError(null);
    const result = await list(target, term).catch(() => ({ ok: false as const, error: "The connection was lost — try again." }));
    setLoading(false);
    if (!result.ok) return setError(result.error);
    setPicked(result.picked);
    setOptions(result.options);
    setMore(result.more);
  }

  function start() {
    setOpen(true);
    setSearch("");
    setAdded([]);
    setRemoved([]);
    setPicked([]);
    setOptions([]);
    void load("");
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    formData.set("owner", target.owner);
    formData.set("id", target.id);
    formData.set("pick", target.pick);
    for (const row of added) formData.append("add", row.id);
    for (const id of removed) formData.append("remove", id);
    setError(null);
    startSaving(async () => {
      const result = await save(formData).catch(() => ({ ok: false as const, error: "The connection was lost — try again." }));
      if (!result.ok) return setError(result.error);
      setOpen(false);
      router.refresh();
    });
  }

  const row = (item: MoneyPick, checked: boolean, toggle: () => void) => (
    <li key={item.id}>
      <label className={`flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2 text-sm ${checked ? "border-slate-400 bg-slate-50" : "border-slate-200"}`}>
        <input type="checkbox" checked={checked} onChange={toggle} className="mt-0.5 size-4 shrink-0" />
        <span className="min-w-0">
          <span className="block font-medium text-slate-900">{item.label}</span>
          {item.detail ? <span className="block break-words text-xs text-slate-500">{item.detail}</span> : null}
        </span>
      </label>
    </li>
  );
  const addedIds = new Set(added.map((item) => item.id));
  const free = options.filter((item) => !addedIds.has(item.id));

  return (
    <>
      <button type="button" onClick={start} className="btn btn-xs btn-secondary">
        {label}
      </button>
      {open ? (
        <Modal
          title={title}
          subtitle={subtitle}
          icon={<Link2 className="size-4" />}
          busy={pending}
          onClose={() => setOpen(false)}
          footer={
            <>
              <button type="button" onClick={() => setOpen(false)} disabled={pending} className={modalButton.secondary}>
                Cancel
              </button>
              <button type="submit" form={formId} disabled={pending || loading || !(added.length || removed.length)} className={modalButton.primary}>
                Save
              </button>
            </>
          }
        >
          <div className="grid gap-4">
            <p className="text-sm text-slate-600">{help}</p>
            {picked.length || added.length ? (
              <div>
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Included</p>
                <ul className="grid gap-1.5" data-testid="picked">
                  {picked.map((item) => row(item, !removed.includes(item.id), () => setRemoved((ids) => (ids.includes(item.id) ? ids.filter((id) => id !== item.id) : [...ids, item.id]))))}
                  {added.map((item) => row(item, true, () => setAdded((rows) => rows.filter((entry) => entry.id !== item.id))))}
                </ul>
              </div>
            ) : null}
            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Add</p>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void load(search);
                }}
                className="mb-2 flex gap-2"
              >
                <input value={search} onChange={(event) => setSearch(event.target.value)} aria-label="Search records" placeholder="Name, reference or exact amount" className={modalField.input} />
                <button disabled={loading} className="btn btn-md btn-secondary">
                  Search
                </button>
              </form>
              {loading ? (
                <p className="flex items-center gap-2 py-3 text-sm text-slate-500">
                  <Loader2 className="size-4 animate-spin" /> Loading…
                </p>
              ) : (
                <ul className="grid gap-1.5" data-testid="options">
                  {free.map((item) => row(item, false, () => setAdded((rows) => [...rows, item])))}
                  {!free.length ? <li className="text-sm text-slate-500">Nothing {options.length ? "else " : ""}to add.</li> : null}
                </ul>
              )}
              {more && !loading ? <p className="mt-2 text-xs text-slate-500">Showing the latest {options.length}. Search to find older ones.</p> : null}
            </div>
            <form id={formId} onSubmit={onSubmit} className="grid gap-3">
              {removed.length ? (
                <>
                  <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
                    {removed.length} record{removed.length === 1 ? "" : "s"} will be taken out. Confirm with your password.
                  </p>
                  <PasswordFields username={username} />
                </>
              ) : null}
              {error ? <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p> : null}
            </form>
          </div>
        </Modal>
      ) : null}
    </>
  );
}
