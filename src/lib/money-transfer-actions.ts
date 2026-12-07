"use server";

import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { auditChange, diffFields, requireReauthWhen } from "@/lib/entity-guard";
import { SIGNED_OUT, currentUser } from "@/lib/session";
import { logAppError, summarizeFormData } from "@/lib/error-log";
import { buildKey, fileExists, getSignedUploadUrl, uploadFile } from "@/lib/storage";
import { DIRECT_SLIP_BYTES, isSlipKey, MAX_SLIPS, parseTransferInput, SLIP_FOLDER, slipContentType, slipError, sriLankaToday } from "@/lib/money-transfers";

type Result = { ok: true } | { ok: false; error: string };
type Slip = { fileUrl: string; fileName: string };

/** Failures come back as a message (the form stays filled in) and land in the Error Log. */
async function guarded<T>(where: string, formData: FormData | null, run: () => Promise<T>): Promise<T | { ok: false; error: string }> {
  const started = Date.now();
  try {
    return await run();
  } catch (error) {
    const ref = await logAppError("server-action", { where: `money-sent: ${where}`, error, input: summarizeFormData(formData), durationMs: Date.now() - started });
    return { ok: false, error: `That didn't work — please try again${ref ? ` (error ref ${ref})` : ""}.` };
  }
}

function refresh() {
  for (const path of ["/money-sent", "/dashboard", "/recycle-bin"]) revalidatePath(path);
}

/** Link for uploading one slip straight to storage (phone photos are often too big for the app server). */
export async function startSlipUpload(fileName: string, size: number): Promise<{ ok: true; key: string; url: string; contentType: string } | { ok: false; error: string }> {
  if (!(await currentUser())) return SIGNED_OUT;
  const error = slipError(fileName, size);
  if (error) return { ok: false, error };
  return guarded("startSlipUpload", null, async () => {
    const contentType = slipContentType(fileName)!;
    const key = buildKey(SLIP_FOLDER, fileName.slice(-100));
    return { ok: true as const, key, url: await getSignedUploadUrl(key, contentType), contentType };
  });
}

/** Fallback when the browser can't reach storage directly. Small files only. */
export async function uploadSlipDirect(formData: FormData): Promise<{ ok: true; key: string } | { ok: false; error: string }> {
  if (!(await currentUser())) return SIGNED_OUT;
  const file = formData.get("file");
  if (!(file instanceof File)) return { ok: false, error: "Choose a file." };
  const error = slipError(file.name, file.size);
  if (error) return { ok: false, error };
  if (file.size > DIRECT_SLIP_BYTES) return { ok: false, error: `${file.name} couldn't be uploaded — check your connection and try again.` };
  return guarded("uploadSlipDirect", formData, async () => ({ ok: true as const, key: await uploadFile(Buffer.from(await file.arrayBuffer()), buildKey(SLIP_FOLDER, file.name.slice(-100)), slipContentType(file.name)!) }));
}

/** Slips named by the form, accepted only if they're ours and really arrived in storage. */
async function readSlips(formData: FormData): Promise<{ ok: true; slips: Slip[] } | { ok: false; error: string }> {
  const keys = formData.getAll("slipKey").map(String);
  const names = formData.getAll("slipName").map(String);
  if (keys.length > MAX_SLIPS) return { ok: false, error: `Attach at most ${MAX_SLIPS} slips.` };
  if (!keys.every(isSlipKey)) return { ok: false, error: "One of the slips isn't valid — attach it again." };
  const present = await Promise.all(keys.map((key) => fileExists(key)));
  if (present.includes(false)) return { ok: false, error: "One of the slips didn't finish uploading — attach it again." };
  return { ok: true, slips: keys.map((fileUrl, index) => ({ fileUrl, fileName: (names[index] || "Slip").slice(0, 200) })) };
}

export async function createMoneyTransfer(formData: FormData): Promise<Result> {
  const user = await currentUser();
  if (!user) return SIGNED_OUT;
  const parsed = parseTransferInput((name) => formData.get(name), sriLankaToday());
  if (!parsed.ok) return parsed;
  return guarded("createMoneyTransfer", formData, async () => {
    const slips = await readSlips(formData);
    if (!slips.ok) return slips;
    const submissionKey = String(formData.get("submissionKey") || "").slice(0, 100) || null;
    try {
      await prisma.moneyTransfer.create({
        data: { ...parsed.data, sentDate: new Date(parsed.data.sentDate), submissionKey, createdById: user.id, slips: { create: slips.slips } },
      });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002" && submissionKey)) throw error;
      // The same form arrived twice (double click, retry after a lost reply): it's already saved —
      // unless it was changed in between, which must not be dropped silently.
      const saved = await prisma.moneyTransfer.findUnique({ where: { submissionKey }, include: { slips: { select: { fileUrl: true } } } });
      const sameSlips = saved && slips.slips.every((slip) => saved.slips.some((row) => row.fileUrl === slip.fileUrl));
      if (!saved || !sameSlips || diffFields(saved as unknown as Record<string, unknown>, parsed.data).length) {
        return { ok: false as const, error: "This transfer was already saved with the earlier details. Reload the page and use Edit on it in the list." };
      }
    }
    refresh();
    return { ok: true as const };
  });
}

const SENSITIVE = ["sentDate", "currency", "foreignAmount", "lkrAmount"];

// Recipient, reference and note are non-sensitive; amounts, currency and date change the totals and
// rates, so editing them (or deleting) needs a password and is audit-logged — same as expenses.
export async function updateMoneyTransfer(formData: FormData): Promise<Result> {
  const user = await currentUser();
  if (!user) return SIGNED_OUT;
  const parsed = parseTransferInput((name) => formData.get(name), sriLankaToday());
  if (!parsed.ok) return parsed;
  return guarded("updateMoneyTransfer", formData, async () => {
    const id = String(formData.get("id") || "");
    const transfer = await prisma.moneyTransfer.findFirst({ where: { id, deletedAt: null } });
    if (!transfer) return { ok: false as const, error: "This transfer no longer exists." };
    const changes = diffFields(transfer as unknown as Record<string, unknown>, parsed.data);
    const sensitive = changes.some((change) => SENSITIVE.includes(change.field));
    const guard = await requireReauthWhen(formData, sensitive);
    if (!guard.ok) return guard;
    await prisma.moneyTransfer.update({ where: { id }, data: { ...parsed.data, sentDate: new Date(parsed.data.sentDate) } });
    if (sensitive) await auditChange("SensitiveEdit", "MoneyTransfer", id, user.id, { changes });
    refresh();
    return { ok: true as const };
  });
}

export async function deleteMoneyTransfer(formData: FormData): Promise<Result> {
  const user = await currentUser();
  if (!user) return SIGNED_OUT;
  return guarded("deleteMoneyTransfer", formData, async () => {
    const guard = await requireReauthWhen(formData, true);
    if (!guard.ok) return guard;
    const id = String(formData.get("id") || "");
    const transfer = await prisma.moneyTransfer.findFirst({ where: { id, deletedAt: null } });
    if (!transfer) return { ok: false as const, error: "This transfer no longer exists." };
    await prisma.moneyTransfer.update({ where: { id }, data: { deletedAt: new Date() } });
    await auditChange("SensitiveDelete", "MoneyTransfer", id, user.id, { currency: transfer.currency, foreignAmount: Number(transfer.foreignAmount), lkrAmount: Number(transfer.lkrAmount), sentDate: transfer.sentDate.toISOString().slice(0, 10) });
    refresh();
    return { ok: true as const };
  });
}

export async function addTransferSlips(formData: FormData): Promise<Result> {
  if (!(await currentUser())) return SIGNED_OUT;
  return guarded("addTransferSlips", formData, async () => {
    const id = String(formData.get("id") || "");
    const transfer = await prisma.moneyTransfer.findFirst({ where: { id, deletedAt: null }, include: { slips: { select: { fileUrl: true } } } });
    if (!transfer) return { ok: false as const, error: "This transfer no longer exists." };
    const result = await readSlips(formData);
    if (!result.ok) return result;
    const existing = new Set(transfer.slips.map((slip) => slip.fileUrl));
    const added = result.slips.filter((slip) => !existing.has(slip.fileUrl));
    if (existing.size + added.length > MAX_SLIPS) return { ok: false as const, error: `A transfer can have at most ${MAX_SLIPS} slips.` };
    await prisma.moneyTransferSlip.createMany({ data: added.map((slip) => ({ ...slip, moneyTransferId: id })) });
    refresh();
    return { ok: true as const };
  });
}

/** Detaches a slip. The file itself stays in storage; its key is kept in the activity log. */
export async function removeTransferSlip(formData: FormData): Promise<Result> {
  const user = await currentUser();
  if (!user) return SIGNED_OUT;
  return guarded("removeTransferSlip", formData, async () => {
    const slip = await prisma.moneyTransferSlip.findUnique({ where: { id: String(formData.get("slipId") || "") } });
    if (!slip) return { ok: false as const, error: "That slip was already removed." };
    await prisma.moneyTransferSlip.delete({ where: { id: slip.id } });
    await auditChange("Delete", "MoneyTransferSlip", slip.id, user.id, { moneyTransferId: slip.moneyTransferId, fileName: slip.fileName, fileUrl: slip.fileUrl });
    refresh();
    return { ok: true as const };
  });
}
