"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeftRight, ArrowDownLeft, Send } from "lucide-react";
import toast from "react-hot-toast";
import type { ActionResult } from "@/components/ui/editable-row";
import { useSavingTransition } from "@/components/ui/saving";
import { SlipPicker } from "@/components/money-sent/slip-picker";
import { attachSlips, SlipError, type SlipApi } from "@/components/money-sent/slip-upload";
import { formatMoney } from "@/lib/currency";
import { CURRENCIES, formatForeign, formatRate } from "@/lib/money-transfers";

export const LABEL = "grid min-w-0 content-start gap-1 text-sm text-slate-700";
export const INPUT = "w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2";
/** A rate this far from the previous one is more often a typo than the market. */
const ODD_RATE = 0.1;

export const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const rateFrom = (lkr: string, foreign: string) => (Number(lkr) > 0 && Number(foreign) > 0 ? String(Number((Number(lkr) / Number(foreign)).toFixed(6))) : "");
const lkrFrom = (rate: string, foreign: string) => (Number(rate) > 0 && Number(foreign) > 0 ? (Number(rate) * Number(foreign)).toFixed(2) : "");

type Mode = "both" | "sent" | "received";
const MODES: { value: Mode; label: string; hint: string; icon: ReactNode }[] = [
  { value: "both", label: "Both at once", hint: "Saves one received and one sent, linked to each other. You can link more to either of them later.", icon: <ArrowLeftRight /> },
  { value: "sent", label: "Sent only", hint: "Saves only the LKR sent. Link it to what was received later, from the list.", icon: <Send /> },
  { value: "received", label: "Received only", hint: "Saves only the currency received. Link it to what was sent later, from the list.", icon: <ArrowDownLeft /> },
];

function Side({ title, files, onFiles, children }: { title: string; files: File[]; onFiles: (files: File[]) => void; children: ReactNode }) {
  return (
    <fieldset className="grid min-w-0 content-start gap-3 rounded-xl border border-slate-200 p-3 sm:grid-cols-2 sm:p-4">
      <legend className="px-1 text-sm font-semibold text-slate-900">{title}</legend>
      {children}
      <div className={`${LABEL} sm:col-span-2`}>
        Slips (optional)
        <SlipPicker files={files} onChange={onFiles} />
      </div>
    </fieldset>
  );
}

/** Record money received abroad, LKR sent in Sri Lanka, or both (linked). */
export function TransferForm({ action, slips, today, lastRates, groups = [] }: { action: (formData: FormData) => Promise<ActionResult>; slips: SlipApi; today: string; lastRates: Record<string, number>; groups?: { id: string; label: string }[] }) {
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("both");
  const [currency, setCurrency] = useState("JPY");
  const [foreign, setForeign] = useState("");
  const [lkr, setLkr] = useState("");
  const [rate, setRate] = useState("");
  const [typed, setTyped] = useState<"lkr" | "rate">("lkr");
  const [sentFiles, setSentFiles] = useState<File[]>([]);
  const [receivedFiles, setReceivedFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  // One per saved form, kept across retries: the server saves each key only once.
  const [submissionKey, setSubmissionKey] = useState(newKey);
  const [pending, startSaving] = useSavingTransition("Saving…");
  const hasSent = mode !== "received";
  const hasReceived = mode !== "sent";

  function changeForeign(next: string) {
    setForeign(next);
    if (typed === "rate") setLkr(lkrFrom(rate, next));
    else setRate(rateFrom(lkr, next));
  }

  const lastRate = lastRates[currency];
  const oddBy = mode === "both" && lastRate && Number(lkr) > 0 && Number(foreign) > 0 ? Number(lkr) / Number(foreign) / lastRate - 1 : 0;

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const formData = new FormData(form);
    formData.set("submissionKey", submissionKey);
    formData.set("mode", mode);
    setError(null);
    startSaving(async () => {
      try {
        if (hasReceived) await attachSlips(formData, receivedFiles, slips, "received_");
        if (hasSent) await attachSlips(formData, sentFiles, slips, "sent_");
        const result = await action(formData);
        if (!result.ok) {
          setError(result.error);
          return;
        }
      } catch (problem) {
        setError(problem instanceof SlipError ? problem.message : "The connection was lost. Press Save again — it won't be saved twice.");
        return;
      }
      const received = formatForeign(Number(foreign), currency);
      toast.success(mode === "both" ? `Saved: ${formatMoney(lkr)} for ${received}` : mode === "sent" ? `Saved: ${formatMoney(lkr)} sent` : `Saved: ${received} received`);
      form.reset();
      setCurrency(currency);
      setForeign("");
      setLkr("");
      setRate("");
      setTyped("lkr");
      setSentFiles([]);
      setReceivedFiles([]);
      setSubmissionKey(newKey());
      router.refresh();
    });
  }

  return (
    <form onSubmit={onSubmit} className="grid min-w-0 gap-4" data-testid="transfer-form">
      <div className="grid gap-2">
        <div role="group" aria-label="What to record" className="flex flex-wrap gap-1.5">
          {MODES.map((option) => (
            <button key={option.value} type="button" aria-pressed={mode === option.value} onClick={() => setMode(option.value)} className={`btn btn-md ${mode === option.value ? "btn-primary" : "btn-secondary"}`}>
              {option.icon} {option.label}
            </button>
          ))}
        </div>
        <p className="text-xs text-slate-500">{MODES.find((option) => option.value === mode)!.hint}</p>
      </div>
      <div className={`grid min-w-0 gap-4 ${mode === "both" ? "xl:grid-cols-2" : ""}`}>
        {hasReceived ? (
          <Side title="Received abroad" files={receivedFiles} onFiles={setReceivedFiles}>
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
              Date received
              <input name="receivedDate" type="date" required max={today} defaultValue={today} className={INPUT} />
            </label>
            <label className={LABEL}>
              Received from (optional)
              <input name="payerName" maxLength={200} className={INPUT} />
            </label>
            <label className={LABEL}>
              Account received in (optional)
              <input name="payerAccount" maxLength={200} placeholder="Bank and account number" className={INPUT} />
            </label>
            <label className={LABEL}>
              Reference (optional)
              <input name="received_reference" maxLength={200} className={INPUT} />
            </label>
            <label className={`${LABEL} sm:col-span-2`}>
              Note (optional)
              <input name="received_note" maxLength={2000} className={INPUT} />
            </label>
          </Side>
        ) : null}
        {hasSent ? (
          <Side title="Sent in Sri Lanka" files={sentFiles} onFiles={setSentFiles}>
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
            {mode === "both" ? (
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
            ) : null}
            {Math.abs(oddBy) > ODD_RATE ? (
              <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 sm:col-span-2">
                This rate is {Math.abs(oddBy * 100).toFixed(0)}% {oddBy > 0 ? "higher" : "lower"} than your last {currency} rate. Check both amounts before saving.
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
              <input name="sent_reference" maxLength={200} className={INPUT} />
            </label>
            <label className={`${LABEL} sm:col-span-2`}>
              Note (optional)
              <input name="sent_note" maxLength={2000} className={INPUT} />
            </label>
          </Side>
        ) : null}
      </div>
      {groups.length ? (
        <label className={`${LABEL} sm:max-w-md`}>
          Group (optional)
          <select name="groupId" defaultValue="" className={INPUT}>
            <option value="">No group</option>
            {groups.map((group) => (
              <option key={group.id} value={group.id}>
                {group.label}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {error ? <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p> : null}
      <button disabled={pending} className="btn btn-md btn-primary">
        {pending ? "Saving…" : mode === "both" ? "Save both" : mode === "sent" ? "Save money sent" : "Save money received"}
      </button>
    </form>
  );
}
