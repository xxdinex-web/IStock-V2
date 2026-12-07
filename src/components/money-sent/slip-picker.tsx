"use client";

import { useRef, useState } from "react";
import { FileText, Paperclip, X } from "lucide-react";
import { MAX_SLIPS, SLIP_ACCEPT, slipError } from "@/lib/money-transfers";

/** Choose several images/PDFs, adding to the ones already picked; wrong files are refused at once. */
export function SlipPicker({ files, onChange, max = MAX_SLIPS }: { files: File[]; onChange: (files: File[]) => void; max?: number }) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  function add(picked: File[]) {
    const problems = picked.map((file) => slipError(file.name, file.size)).filter(Boolean);
    const next = [...files, ...picked.filter((file) => !slipError(file.name, file.size))];
    if (next.length > max) problems.push(`Only ${max} slip${max === 1 ? "" : "s"} can be added.`);
    setError(problems.join(" ") || null);
    onChange(next.slice(0, max));
    if (input.current) input.current.value = "";
  }

  return (
    <div className="grid min-w-0 gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => input.current?.click()} disabled={files.length >= max} className="btn btn-md btn-secondary">
          <Paperclip /> Add slips
        </button>
        <span className="text-xs text-slate-500">Images or PDF, up to 15 MB each</span>
        <input ref={input} type="file" multiple accept={SLIP_ACCEPT} aria-label="Slips" onChange={(event) => add(Array.from(event.target.files ?? []))} className="hidden" />
      </div>
      {files.length ? (
        <ul className="flex flex-wrap gap-1.5">
          {files.map((file, index) => (
            <li key={`${file.name}-${index}`} className="flex min-w-0 max-w-full items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 py-1 pl-2 pr-1 text-xs text-slate-700">
              <FileText className="size-3.5 shrink-0" />
              <span className="min-w-0 truncate">{file.name}</span>
              <button type="button" aria-label={`Remove ${file.name}`} onClick={() => onChange(files.filter((_, position) => position !== index))} className="rounded p-1 text-slate-500 hover:bg-slate-200">
                <X className="size-3" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {error ? <p role="alert" className="text-xs text-red-700">{error}</p> : null}
    </div>
  );
}
