"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import toast from "react-hot-toast";
import type { ActionResult } from "@/components/ui/editable-row";
import { useSavingTransition } from "@/components/ui/saving";
import { INPUT, LABEL, newKey } from "@/components/money-sent/transfer-form";

/** Create a group: a name and the days it covers. Records are added from the list afterwards. */
export function GroupForm({ action, from, to }: { action: (formData: FormData) => Promise<ActionResult>; from: string; to: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [submissionKey, setSubmissionKey] = useState(newKey);
  const [pending, startSaving] = useSavingTransition("Saving group…");

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const formData = new FormData(form);
    formData.set("submissionKey", submissionKey);
    setError(null);
    startSaving(async () => {
      const result = await action(formData).catch(() => ({ ok: false as const, error: "The connection was lost. Press Save again — it won't be saved twice." }));
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast.success(`Group "${formData.get("name")}" saved. Add records to it below.`);
      form.reset();
      setSubmissionKey(newKey());
      router.refresh();
    });
  }

  return (
    <form onSubmit={onSubmit} className="grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-5" data-testid="group-form">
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
      <button disabled={pending} className="btn btn-md btn-primary">
        {pending ? "Saving…" : "Create group"}
      </button>
      {error ? <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 sm:col-span-2 xl:col-span-5">{error}</p> : null}
    </form>
  );
}
