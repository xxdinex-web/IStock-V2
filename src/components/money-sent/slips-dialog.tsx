"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ExternalLink, Paperclip } from "lucide-react";
import type { ActionResult } from "@/components/ui/editable-row";
import { PasswordConfirmDialog } from "@/components/ui/password-confirm-dialog";
import { Modal, modalButton } from "@/components/ui/modal";
import { useSavingTransition } from "@/components/ui/saving";
import { SlipPicker } from "@/components/money-sent/slip-picker";
import { attachSlips, SlipError, type SlipApi } from "@/components/money-sent/slip-upload";
import { MAX_SLIPS } from "@/lib/money-transfers";

type Action = (formData: FormData) => Promise<ActionResult>;

/** View, add and remove the slips of one saved record. */
export function SlipsDialog({ kind, id, title, slips, api, username, addAction, removeAction }: { kind: "sent" | "received"; id: string; username?: string; title: string; slips: { id: string; name: string; url: string }[]; api: SlipApi; addAction: Action; removeAction: Action }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, startSaving] = useSavingTransition("Uploading slips…");

  function save() {
    setError(null);
    startSaving(async () => {
      const formData = new FormData();
      formData.set("kind", kind);
      formData.set("id", id);
      try {
        await attachSlips(formData, files, api);
        const result = await addAction(formData);
        if (!result.ok) {
          setError(result.error);
          return;
        }
      } catch (problem) {
        setError(problem instanceof SlipError ? problem.message : "The connection was lost — try again.");
        return;
      }
      setFiles([]);
      router.refresh();
    });
  }

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="btn btn-xs btn-secondary">
        <Paperclip /> {slips.length ? `Slips (${slips.length})` : "Add slip"}
      </button>
      {open ? (
        <Modal
          title="Slips"
          subtitle={title}
          icon={<Paperclip className="size-4" />}
          busy={pending}
          onClose={() => setOpen(false)}
          footer={
            <>
              <button type="button" onClick={() => setOpen(false)} disabled={pending} className={modalButton.secondary}>
                Close
              </button>
              {files.length ? (
                <button type="button" onClick={save} disabled={pending} className={modalButton.primary}>
                  Save {files.length} slip{files.length === 1 ? "" : "s"}
                </button>
              ) : null}
            </>
          }
        >
          <div className="grid gap-4">
            {slips.length ? (
              <ul className="grid gap-2">
                {slips.map((slip) => (
                  <li key={slip.id} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm">
                    <a href={slip.url} target="_blank" rel="noreferrer" className="flex min-w-0 items-center gap-1.5 text-slate-800 underline">
                      <span className="min-w-0 truncate">{slip.name}</span>
                      <ExternalLink className="size-3.5 shrink-0" />
                    </a>
                    <PasswordConfirmDialog label="Remove" title="Remove this slip?" message={`${slip.name} goes to the Recycle Bin, where it can be restored for 30 days.`} confirmLabel="Remove" username={username} fields={{ slipId: slip.id }} action={removeAction} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-slate-500">No slips attached yet.</p>
            )}
            {slips.length < MAX_SLIPS ? <SlipPicker files={files} onChange={setFiles} max={MAX_SLIPS - slips.length} /> : null}
            {error ? <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p> : null}
          </div>
        </Modal>
      ) : null}
    </>
  );
}
