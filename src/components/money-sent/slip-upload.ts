import { DIRECT_SLIP_BYTES } from "@/lib/money-transfers";

/** Server actions used for slips. Passed in, so the UI test harness can run without storage. */
export type SlipApi = {
  start: (fileName: string, size: number) => Promise<{ ok: true; key: string; url: string; contentType: string } | { ok: false; error: string }>;
  direct: (formData: FormData) => Promise<{ ok: true; key: string } | { ok: false; error: string }>;
};

/** A problem worth showing as it is (anything else thrown here means the connection was lost). */
export class SlipError extends Error {}

// Already uploaded files, so pressing Save again after an error doesn't upload them twice.
const uploaded = new WeakMap<File, string>();

async function uploadOne(file: File, api: SlipApi): Promise<string> {
  const done = uploaded.get(file);
  if (done) return done;
  const started = await api.start(file.name, file.size);
  if (!started.ok) throw new SlipError(started.error);
  let key = started.key;
  const response = await fetch(started.url, { method: "PUT", body: file, headers: { "Content-Type": started.contentType } }).catch(() => null);
  if (!response?.ok) {
    // Storage can't be reached from this browser: smaller files can still go through the app.
    if (file.size > DIRECT_SLIP_BYTES) throw new SlipError(`${file.name} couldn't be uploaded — check your connection and try again.`);
    const formData = new FormData();
    formData.set("file", file);
    const direct = await api.direct(formData);
    if (!direct.ok) throw new SlipError(direct.error);
    key = direct.key;
  }
  uploaded.set(file, key);
  return key;
}

/** Uploads the files and adds them to the form as slipKey / slipName pairs (with a prefix when the form has two sets). */
export async function attachSlips(formData: FormData, files: File[], api: SlipApi, prefix = "") {
  for (const file of files) {
    formData.append(`${prefix}slipKey`, await uploadOne(file, api));
    formData.append(`${prefix}slipName`, file.name);
  }
}
