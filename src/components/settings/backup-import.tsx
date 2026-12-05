"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { importBackupDirect, importUploadedBackup, startBackupUpload } from "@/lib/backup-actions";
import type { ImportSummary } from "@/lib/backup";

const DIRECT_LIMIT = 7 * 1024 * 1024; // server actions accept up to 8 MB

// A server action answers "undefined" when the server timed out or crashed instead of replying.
const NO_REPLY =
  "The server stopped before the import finished (it took too long). Whatever was added so far is kept — import only adds what's missing, so press Import Backup again to continue.";

const LABELS: Record<string, string> = {
  files: "Images & files",
  businessRecords: "Company details, comments & price history",
  lotAccessoryItem: "Lot accessory batches",
};

function label(entity: string) {
  return LABELS[entity] ?? entity.replace(/([A-Z])/g, " $1").replace(/^./, (char) => char.toUpperCase());
}

/** Upload with progress straight to the signed storage link. */
function putWithProgress(url: string, file: File, contentType: string, onProgress: (percent: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("PUT", url);
    request.setRequestHeader("Content-Type", contentType);
    request.upload.onprogress = (event) => event.lengthComputable && onProgress(Math.round((event.loaded / event.total) * 100));
    request.onload = () => (request.status >= 200 && request.status < 300 ? resolve() : reject(new Error(`Upload failed (${request.status})`)));
    request.onerror = () => reject(new Error("Upload failed"));
    request.send(file);
  });
}

/**
 * Import a backup (.zip with images, or an older .json). Big files go straight to storage, then
 * the server imports them; shows progress and the result.
 */
export function BackupImport() {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [stage, setStage] = useState<"idle" | "uploading" | "importing" | "done" | "error">("idle");
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const [summary, setSummary] = useState<ImportSummary | null>(null);

  async function start() {
    if (!file) return;
    setMessage(null);
    setSummary(null);
    setProgress(0);
    try {
      let result: Awaited<ReturnType<typeof importUploadedBackup>>;
      const upload = await startBackupUpload(file.name, file.size);
      if (!upload) throw new Error("The server didn't respond — check your connection and try again.");
      if (!upload.ok) throw new Error(upload.error);
      setStage("uploading");
      try {
        await putWithProgress(upload.url, file, upload.contentType, setProgress);
        setStage("importing");
        result = await importUploadedBackup(upload.key, file.name);
      } catch (error) {
        // Direct upload blocked (network/firewall)? Small files can still go via the server.
        if (file.size > DIRECT_LIMIT) throw error;
        setStage("importing");
        const formData = new FormData();
        formData.set("backupFile", file);
        result = await importBackupDirect(formData);
      }
      if (!result) throw new Error(NO_REPLY);
      if (!result.ok) throw new Error(result.error);
      setSummary(result.summary);
      setStage("done");
      setFile(null);
      if (input.current) input.current.value = "";
      router.refresh();
    } catch (error) {
      setStage("error");
      setMessage(error instanceof Error ? error.message : "The import failed.");
    }
  }

  const busy = stage === "uploading" || stage === "importing";
  const rows = summary?.filter((row) => row.created > 0 || row.skipped > 0 || row.errors > 0) ?? [];

  return (
    <div className="grid gap-2" data-testid="backup-import">
      <label className="grid gap-1 text-sm text-slate-700">
        Import from a backup file (.zip, or an older .json)
        <input
          ref={input}
          type="file"
          accept=".zip,.json,application/zip,application/json"
          disabled={busy}
          onChange={(event) => {
            setFile(event.target.files?.[0] ?? null);
            setStage("idle");
            setMessage(null);
          }}
          className="w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
        />
      </label>
      <button type="button" onClick={start} disabled={!file || busy} className="btn btn-md btn-secondary">
        {stage === "uploading" ? `Uploading… ${progress}%` : stage === "importing" ? "Importing records and images…" : "Import Backup"}
      </button>
      {stage === "uploading" ? (
        <div className="h-1.5 overflow-hidden rounded-full bg-slate-100">
          <div className="h-full rounded-full bg-[#2a78d6] transition-all" style={{ width: `${progress}%` }} />
        </div>
      ) : null}
      {busy ? <p className="text-xs text-slate-500">Keep this page open until it finishes.</p> : null}
      {message ? <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{message}</p> : null}
      {stage === "done" && summary ? (
        <div className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-900">
          <p className="mb-2 font-medium">Import complete</p>
          <div className="grid gap-1">
            {rows.map((row) => (
              <p key={row.entity} className="flex flex-wrap justify-between gap-x-2 text-xs">
                <span>{label(row.entity)}</span>
                <span>
                  {row.created} added · {row.skipped} already existed{row.errors ? ` · ${row.errors} failed` : ""}
                </span>
              </p>
            ))}
            {!rows.length ? <p className="text-xs">No records found in that file.</p> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
