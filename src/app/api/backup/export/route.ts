import { NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { canManageUsers } from "@/lib/rbac";
import { exportBackup, exportBackupArchive } from "@/lib/backup";
import { deleteFile, getSignedDownloadUrl, listFiles, uploadFile } from "@/lib/storage";
import { logAppError } from "@/lib/error-log";

// Fetching every image from storage can take a while on a big backup.
export const maxDuration = 60;
export const dynamic = "force-dynamic";

const EXPORT_PREFIX = "backups/exports/";

/**
 * Full backup download (admins). Builds a .zip of every record plus every image, saves it to
 * storage and redirects the browser to a short-lived download link — the zip never passes
 * through the app server's response (which is capped at a few MB on Vercel).
 * `?format=json` still returns the records-only JSON file directly.
 */
export async function GET(request: Request) {
  const session = await getServerSession(authOptions);
  if (!session?.user || session.error || !canManageUsers(session.user.role as "admin" | "manager" | "staff" | undefined)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const day = new Date().toISOString().slice(0, 10);

  if (new URL(request.url).searchParams.get("format") === "json") {
    const json = await exportBackup();
    return new NextResponse(json, {
      headers: { "Content-Type": "application/json", "Content-Disposition": `attachment; filename="istockpro-backup-${day}.json"` },
    });
  }

  try {
    const { zip } = await exportBackupArchive();
    const key = `${EXPORT_PREFIX}${day}-${randomUUID()}.zip`;
    await uploadFile(zip, key, "application/zip");
    // Old export zips are only needed for the download itself — clear ones older than a day.
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    await Promise.all(
      (await listFiles(EXPORT_PREFIX).catch(() => []))
        .filter((file) => file.key !== key && file.lastModified && file.lastModified.getTime() < cutoff)
        .map((file) => deleteFile(file.key).catch(() => undefined))
    );
    return NextResponse.redirect(await getSignedDownloadUrl(key, `istockpro-backup-${day}.zip`), 303);
  } catch (error) {
    const ref = await logAppError("api", { where: "api/backup/export", error }, session.user.id);
    return NextResponse.json({ error: `The backup couldn't be created${ref ? ` (error ref ${ref})` : ""}. Try "records only" (?format=json) or try again.` }, { status: 500 });
  }
}
