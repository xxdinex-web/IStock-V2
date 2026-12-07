import { getServerSession } from "next-auth";
import { authOptions, LOGIN_LOCKOUT_THRESHOLD, LOGIN_LOCKOUT_WINDOW_MS, verifyCredentials } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

/**
 * Confirms the *currently logged-in* user's own password, reading `confirmUsername`/
 * `confirmPassword` off the submitted FormData. Used by server actions that let someone
 * correct a value from an earlier lot stage — see the stage-relative re-auth rule in
 * src/app/(app)/lots/[id]/page.tsx.
 *
 * Wrong passwords are counted as at login, so someone at an unlocked screen can't keep guessing. They
 * have their own count ("ReauthFailure"): mistyping here must not lock the person out of logging in.
 */
export async function checkReauth(formData: FormData): Promise<{ ok: true } | { ok: false; error: string }> {
  const session = await getServerSession(authOptions);
  const confirmUsername = String(formData.get("confirmUsername") || "").trim();
  const confirmPassword = String(formData.get("confirmPassword") || "");

  if (!confirmUsername || !confirmPassword) {
    return { ok: false, error: "Enter your username and password to confirm this change." };
  }
  if (!session?.user?.id) {
    return { ok: false, error: "Your session has ended — log in again." };
  }
  if (confirmUsername.toLowerCase() !== (session.user.username || "").toLowerCase()) {
    return { ok: false, error: "That username doesn't match your logged-in account." };
  }
  const userId = session!.user!.id;
  const failures = await prisma.auditLog.count({ where: { action: "ReauthFailure", entityType: "User", entityId: userId, createdAt: { gte: new Date(Date.now() - LOGIN_LOCKOUT_WINDOW_MS) } } });
  if (failures >= LOGIN_LOCKOUT_THRESHOLD) {
    return { ok: false, error: "Too many wrong passwords. Wait 15 minutes and try again." };
  }
  const verified = await verifyCredentials(session!.user!.username!, confirmPassword);
  if (!verified) {
    await prisma.auditLog.create({ data: { action: "ReauthFailure", entityType: "User", entityId: userId, userId, details: {} } });
    return { ok: false, error: "Incorrect username or password." };
  }
  return { ok: true };
}
