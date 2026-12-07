import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { authOptions } from "@/lib/auth";
import { canManageUsers, canViewCost } from "@/lib/rbac";

/**
 * Login and role checks for pages and server actions.
 *
 * Every page and every server action must check for itself. The (app) layout isn't enough: an
 * action can be called without rendering any page, and moving between pages doesn't run the
 * layout again. tests/unit/access-guards.test.mjs fails if a page or an action has no check.
 *
 *  - action returning { ok, error }: if (!(await currentUser())) return SIGNED_OUT;
 *  - page, or action returning nothing: await requireUser();
 *  - same for admins/managers: currentManager() / requireManager(), and requireAdmin().
 */

export const SIGNED_OUT = { ok: false as const, error: "Your session has ended — log in again." };
export const MANAGERS_ONLY = { ok: false as const, error: "Only admins and managers can do this." };

/** The logged-in user, or null when signed out, expired or disabled (see the session callback in auth.ts). */
export async function currentUser() {
  const session = await getServerSession(authOptions);
  return session?.user && !session.error ? session.user : null;
}

export async function currentManager() {
  const user = await currentUser();
  return user && canViewCost(user.role) ? user : null;
}

export async function requireUser() {
  const user = await currentUser();
  if (!user) redirect("/login");
  return user;
}

export async function requireManager() {
  const user = await requireUser();
  if (!canViewCost(user.role)) redirect("/dashboard");
  return user;
}

export async function requireAdmin() {
  const user = await requireUser();
  if (!canManageUsers(user.role)) redirect("/dashboard");
  return user;
}
