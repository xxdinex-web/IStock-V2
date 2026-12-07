"use server";

import { randomUUID } from "crypto";
import { revalidatePath } from "next/cache";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { canManageUsers } from "@/lib/rbac";
import { importBackupArchive, type ImportSummary } from "@/lib/backup";
import { deleteFile, downloadFile, getSignedUploadUrl } from "@/lib/storage";
import { logAppError } from "@/lib/error-log";

/**
 * Backup import in two steps so big .zip backups (with images) work: the browser uploads the
 * file straight to storage with a signed link (the app server only accepts a few MB per
 * request), then the server reads it from there and imports it.
 */

const UPLOAD_PREFIX = "backups/uploads/";
const MAX_BYTES = 1024 * 1024 * 1024; // 1 GB

type ImportResult = { ok: true; summary: ImportSummary } | { ok: false; error: string };

async function requireAdmin() {
  const session = await getServerSession(authOptions);
  if (!session?.user || !canManageUsers(session.user.role as "admin" | "manager" | "staff" | undefined)) return null;
  return session.user;
}

export async function startBackupUpload(fileName: string, size: number): Promise<{ ok: true; key: string; url: string; contentType: string } | { ok: false; error: string }> {
  const user = await requireAdmin();
  if (!user) return { ok: false, error: "Only admins can import backups." };
  if (!/\.(zip|json)$/i.test(fileName)) return { ok: false, error: "Choose an IStockPro backup file (.zip or .json)." };
  if (!(size > 0) || size > MAX_BYTES) return { ok: false, error: "That file is empty or larger than 1 GB." };
  const contentType = /\.zip$/i.test(fileName) ? "application/zip" : "application/json";
  const key = `${UPLOAD_PREFIX}${randomUUID()}-${fileName.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
  return { ok: true, key, url: await getSignedUploadUrl(key, contentType), contentType };
}

async function runImport(file: Buffer, fileName: string, userId: string): Promise<ImportResult> {
  const { summary, invalid } = await importBackupArchive(file, userId);
  await prisma.auditLog.create({
    data: { action: "BackupImport", entityType: "Backup", entityId: fileName.slice(0, 120), userId, details: invalid ? { invalid: true } : { summary } },
  });
  if (invalid) return { ok: false, error: "That file isn't a valid IStockPro backup." };
  for (const path of ["/settings", "/dashboard", "/lots", "/items/phones", "/sales", "/customers", "/suppliers", "/expenses", "/money-sent", "/quotations", "/reports"]) revalidatePath(path);
  return { ok: true, summary };
}

/** Step 2: import the file the browser just uploaded, then remove the uploaded copy. */
export async function importUploadedBackup(key: string, fileName: string): Promise<ImportResult> {
  const user = await requireAdmin();
  if (!user) return { ok: false, error: "Only admins can import backups." };
  if (!key.startsWith(UPLOAD_PREFIX) || key.includes("..")) return { ok: false, error: "Unknown upload." };
  try {
    const file = await downloadFile(key);
    if (!file) return { ok: false, error: "The upload didn't arrive — please try again." };
    return await runImport(file.data, fileName, user.id);
  } catch (error) {
    const ref = await logAppError("server-action", { where: "settings: importUploadedBackup", error }, user.id);
    return { ok: false, error: `The import failed${ref ? ` (error ref ${ref})` : ""}.` };
  } finally {
    await deleteFile(key).catch(() => undefined);
  }
}

/** Fallback for small files when direct upload isn't possible: send the file to the server. */
export async function importBackupDirect(formData: FormData): Promise<ImportResult> {
  const user = await requireAdmin();
  if (!user) return { ok: false, error: "Only admins can import backups." };
  const file = formData.get("backupFile");
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: "Choose a backup file." };
  try {
    return await runImport(Buffer.from(await file.arrayBuffer()), file.name, user.id);
  } catch (error) {
    const ref = await logAppError("server-action", { where: "settings: importBackupDirect", error }, user.id);
    return { ok: false, error: `The import failed${ref ? ` (error ref ${ref})` : ""}.` };
  }
}
