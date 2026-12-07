"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import toast from "react-hot-toast";
import { useSavingTransition } from "@/components/ui/saving";
import { INPUT, LABEL, newKey } from "@/components/money-sent/fields";
import type { createMoneyGroup, GroupPick } from "@/lib/money-transfer-actions";

/** Create a group: a name and the days it covers. `onCreated` is for the popup that then uses the new group. */
export function GroupForm({ action, from, to, onCreated, onBusy }: { action: typeof createMoneyGroup; from: string; to: string; onCreated?: (group: GroupPick) => void; onBusy?: (busy: boolean) => void }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [submissionKey, setSubmissionKey] = useState(newKey);
  const [pending, startSaving] = useSavingTransition("Saving group…");

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    event.stopPropagation(); // in a popup, React would pass it on to the form behind it
    const form = event.currentTarget;
    const formData = new FormData(form);
    formData.set("submissionKey", submissionKey);
    setError(null);
    onBusy?.(true);
    startSaving(async () => {
      const result = await action(formData).catch(() => ({ ok: false as const, error: "The connection was lost. Press Save again — it won't be saved twice." }));
      onBusy?.(false);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast.success(`Group "${result.group.name}" saved.${onCreated ? "" : " Add records to it below."}`);
      form.reset();
      setSubmissionKey(newKey());
      if (onCreated) onCreated(result.group);
      else router.refresh();
    });
  }

  return (
    <form onSubmit={onSubmit} className={`grid items-end gap-3 sm:grid-cols-2 ${onCreated ? "" : "xl:grid-cols-5"}`} data-testid="group-form">
      <label className={LABEL}>
        Group name
        <input name="name" required maxLength={120} placeholder="December yen" className={INPUT} />
      </label>
      <label className={LABEL}>
        First day
        <input name="fromDate" type="date" required defaultValue={from} className={INPUT} />
      </label>
      <label className={LABEL}>
        Last day
        <input name="toDate" type="date" required defaultValue={to} className={INPUT} />
      </label>
      <label className={LABEL}>
        Group note (optional)
        <input name="note" maxLength={2000} className={INPUT} />
      </label>
      <button disabled={pending} className={`btn btn-md btn-primary ${onCreated ? "sm:col-span-2" : ""}`}>
        {pending ? "Saving…" : "Create group"}
      </button>
      {error ? <p role="alert" className={`rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 sm:col-span-2 ${onCreated ? "" : "xl:col-span-5"}`}>{error}</p> : null}
    </form>
  );
}
