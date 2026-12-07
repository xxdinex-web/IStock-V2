"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import toast from "react-hot-toast";
import type { ActionResult } from "@/components/ui/editable-row";
import { useSavingTransition } from "@/components/ui/saving";
import { SlipPicker } from "@/components/money-sent/slip-picker";
import { attachSlips, SlipError, type SlipApi } from "@/components/money-sent/slip-upload";
import { formatMoney } from "@/lib/currency";
import { CURRENCIES, formatForeign, formatRate } from "@/lib/money-transfers";

const LABEL = "grid min-w-0 content-start gap-1 text-sm text-slate-700";
const INPUT = "w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2";
/** A rate this far from the previous one is more often a typo than the market. */
const ODD_RATE = 0.1;

const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const rateFrom = (lkr: string, foreign: string) => (Number(lkr) > 0 && Number(foreign) > 0 ? String(Number((Number(lkr) / Number(foreign)).toFixed(6))) : "");
const lkrFrom = (rate: string, foreign: string) => (Number(rate) > 0 && Number(foreign) > 0 ? (Number(rate) * Number(foreign)).toFixed(2) : "");

/** Record money sent: currency → foreign amount → LKR (typed, or worked out from a rate). */
export function TransferForm({ action, slips, today, lastRates }: { action: (formData: FormData) => Promise<ActionResult>; slips: SlipApi; today: string; lastRates: Record<string, number> }) {
  const router = useRouter();
  const [currency, setCurrency] = useState("JPY");
  const [foreign, setForeign] = useState("");
  const [lkr, setLkr] = useState("");
  const [rate, setRate] = useState("");
  const [typed, setTyped] = useState<"lkr" | "rate">("lkr");
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  // One per transfer, kept across retries: the server saves each key only once.
  const [submissionKey, setSubmissionKey] = useState(newKey);
  const [pending, startSaving] = useSavingTransition("Saving transfer…");

  function changeForeign(next: string) {
    setForeign(next);
    if (typed === "rate") setLkr(lkrFrom(rate, next));
    else setRate(rateFrom(lkr, next));
  }

  const lastRate = lastRates[currency];
  const oddBy = lastRate && Number(lkr) > 0 && Number(foreign) > 0 ? Number(lkr) / Number(foreign) / lastRate - 1 : 0;

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const formData = new FormData(form);
    formData.set("submissionKey", submissionKey);
    setError(null);
    startSaving(async () => {
      try {
        await attachSlips(formData, files, slips);
        const result = await action(formData);
        if (!result.ok) {
          setError(result.error);
          return;
        }
      } catch (problem) {
        setError(problem instanceof SlipError ? problem.message : "The connection was lost. Press Save again — it won't be saved twice.");
        return;
      }
      toast.success(`Saved: ${formatMoney(lkr)} for ${formatForeign(Number(foreign), currency)}`);
      form.reset();
      setCurrency(currency);
      setForeign("");
      setLkr("");
      setRate("");
      setTyped("lkr");
      setFiles([]);
      setSubmissionKey(newKey());
      router.refresh();
    });
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" data-testid="transfer-form">
      <label className={LABEL}>
        Currency received
        <select name="currency" value={currency} onChange={(event) => setCurrency(event.target.value)} className={INPUT}>
          {CURRENCIES.map((option) => (
            <option key={option.code} value={option.code}>
              {option.code} — {option.name}
            </option>
          ))}
        </select>
      </label>
      <label className={LABEL}>
        Amount in {currency}
        <input name="foreignAmount" type="number" inputMode="decimal" step="0.01" min="0.01" required value={foreign} onChange={(event) => changeForeign(event.target.value)} className={INPUT} />
      </label>
      <label className={LABEL}>
        Sent in LKR
        <input
          name="lkrAmount"
          type="number"
          inputMode="decimal"
          step="0.01"
          min="0.01"
          required
          value={lkr}
          onChange={(event) => {
            setTyped("lkr");
            setLkr(event.target.value);
            setRate(rateFrom(event.target.value, foreign));
          }}
          className={INPUT}
        />
      </label>
      <label className={LABEL}>
        Rate (LKR per 1 {currency})
        <input
          type="number"
          inputMode="decimal"
          step="any"
          min="0"
          value={rate}
          aria-label="Rate"
          onChange={(event) => {
            setTyped("rate");
            setRate(event.target.value);
            setLkr(lkrFrom(event.target.value, foreign));
          }}
          className={INPUT}
        />
        <span className="text-xs text-slate-500">{lastRate ? `Last ${currency} rate: ${formatRate(lastRate)}` : "Fills in by itself, or type it to work out the LKR"}</span>
      </label>
      {Math.abs(oddBy) > ODD_RATE ? (
        <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 sm:col-span-2 xl:col-span-4">
          This rate is {Math.abs(oddBy * 100).toFixed(0)}% {oddBy > 0 ? "higher" : "lower"} than your last {currency} transfer. Check both amounts before saving.
        </p>
      ) : null}
      <label className={LABEL}>
        Date sent
        <input name="sentDate" type="date" required max={today} defaultValue={today} className={INPUT} />
      </label>
      <label className={LABEL}>
        Recipient (optional)
        <input name="recipientName" maxLength={200} className={INPUT} />
      </label>
      <label className={LABEL}>
        Bank account (optional)
        <input name="recipientAccount" maxLength={200} placeholder="Bank and account number" className={INPUT} />
      </label>
      <label className={LABEL}>
        Reference (optional)
        <input name="reference" maxLength={200} className={INPUT} />
      </label>
      <label className={`${LABEL} sm:col-span-2`}>
        Note (optional)
        <input name="note" maxLength={2000} className={INPUT} />
      </label>
      <div className={`${LABEL} sm:col-span-2`}>
        Slips (optional)
        <SlipPicker files={files} onChange={setFiles} />
      </div>
      {error ? <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 sm:col-span-2 xl:col-span-4">{error}</p> : null}
      <button disabled={pending} className="btn btn-md btn-primary sm:col-span-2 xl:col-span-4">
        {pending ? "Saving…" : "Save transfer"}
      </button>
    </form>
  );
}
