import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import bcrypt from "bcryptjs";
import { Prisma, UserRole } from "@prisma/client";
import { requireAdmin, requireUser } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { authOptions } from "@/lib/auth";
import { canManageUsers } from "@/lib/rbac";
import { PageHeader } from "@/components/ui/page-header";
import { InfoHelp } from "@/components/ui/info-help";
import { Card } from "@/components/ui/card";
import type { ImportSummary } from "@/lib/backup";
import { BackupImport } from "@/components/settings/backup-import";
import { COMPANY_FIELDS, COMPANY_PROFILE_ACTION, companyContactLines, getCompanyLogoUrl, getCompanyProfile, type CompanyProfile } from "@/lib/company";
import { buildKey, uploadFile } from "@/lib/storage";
import { logAppError } from "@/lib/error-log";
import { FormSaving } from "@/components/ui/saving";

const ROLE_LEGEND: { role: UserRole; label: string; description: string }[] = [
  { role: "admin", label: "Admin", description: "Full access: manage users and roles, view purchase costs and margins, void invoices, and access every report." },
  { role: "manager", label: "Manager", description: "Views purchase costs, margins, and financial reports, and can void invoices. Cannot manage users." },
  { role: "staff", label: "Staff", description: "Runs day-to-day sales, quotations, lots, and inventory. Cannot see purchase costs/margins, void invoices, or manage users." },
];

type SettingsSearchParams = {
  imported?: string;
  userError?: string;
  userCreated?: string;
  pwError?: string;
  pwSuccess?: string;
  resetError?: string;
  resetSuccess?: string;
  companySaved?: string;
  companyError?: string;
};

// Backup imports (records + images) run as server actions on this page and can take a while.
export const maxDuration = 60;

export default async function SettingsPage({ searchParams }: { searchParams?: SettingsSearchParams }) {
  await requireUser();
  const session = await getServerSession(authOptions);
  const isAdmin = canManageUsers(session?.user?.role as "admin" | "manager" | "staff" | undefined);
  const currentUserId = session?.user?.id;

  const [users, auditLogs, lastImportLog] = await Promise.all([
    prisma.user.findMany({ orderBy: { createdAt: "desc" } }),
    prisma.auditLog.findMany({ orderBy: { createdAt: "desc" }, take: 20, include: { user: true } }),
    prisma.auditLog.findFirst({ where: { action: "BackupImport" }, orderBy: { createdAt: "desc" } }),
  ]);

  const company = await getCompanyProfile();
  const companyLogoUrl = await getCompanyLogoUrl(company);

  // Company details printed on receipts, invoices and quotations (admins only). All optional;
  // each save appends a new CompanyProfile row so earlier versions stay in the audit log.
  async function saveCompanyProfile(formData: FormData) {
    "use server";
    const actor = await getServerSession(authOptions);
    if (!canManageUsers(actor?.user?.role as "admin" | "manager" | "staff" | undefined)) redirect("/settings?companyError=Only admins can change company details.");
    const current = await getCompanyProfile();
    const next: CompanyProfile = {};
    for (const field of COMPANY_FIELDS) {
      const value = String(formData.get(field.key) || "").trim().slice(0, field.multiline ? 400 : 120);
      if (value) next[field.key] = value;
    }
    if (next.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next.email)) redirect("/settings?companyError=That email address doesn't look right.");
    let logoKey = current.logoKey;
    if (formData.get("removeLogo") === "1") logoKey = undefined;
    const logo = formData.get("logo");
    if (logo instanceof File && logo.size > 0) {
      if (!["image/png", "image/jpeg"].includes(logo.type)) redirect("/settings?companyError=The logo must be a PNG or JPG image.");
      if (logo.size > 2 * 1024 * 1024) redirect("/settings?companyError=The logo must be 2 MB or smaller.");
      try {
        logoKey = await uploadFile(Buffer.from(await logo.arrayBuffer()), buildKey("company", logo.name), logo.type);
      } catch (error) {
        const ref = await logAppError("server-action", { where: "settings: saveCompanyProfile (logo upload)", error }, actor?.user?.id);
        redirect(`/settings?companyError=${encodeURIComponent(`Couldn't upload the logo${ref ? ` (error ref ${ref})` : ""}.`)}`);
      }
    }
    if (logoKey) next.logoKey = logoKey;
    await prisma.auditLog.create({ data: { action: COMPANY_PROFILE_ACTION, entityType: "Company", entityId: "profile", userId: actor?.user?.id ?? null, details: next as object } });
    revalidatePath("/settings");
    redirect("/settings?companySaved=1");
  }

  async function createUser(formData: FormData) {
    "use server";
    await requireAdmin();

    const name = String(formData.get("name") || "").trim() || null;
    const username = String(formData.get("username") || "").trim();
    const email = String(formData.get("email") || "").trim() || null;
    const password = String(formData.get("password") || "");
    const roleInput = String(formData.get("role") || "staff");
    const role = (["admin", "manager", "staff"] as const).includes(roleInput as UserRole) ? (roleInput as UserRole) : "staff";

    if (!username || password.length < 8) {
      redirect("/settings?userError=Username is required and password must be at least 8 characters.");
    }

    const passwordHash = await bcrypt.hash(password, 10);

    try {
      await prisma.user.create({ data: { name, username, email, passwordHash, role } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        redirect("/settings?userError=That username or email is already in use.");
      }
      throw error;
    }

    revalidatePath("/settings");
    redirect("/settings?userCreated=1");
  }

  async function updateUser(formData: FormData) {
    "use server";
    const admin = await requireAdmin();

    const id = String(formData.get("id") || "");
    if (!id) return;

    const roleInput = String(formData.get("role") || "staff");
    const role = (["admin", "manager", "staff"] as const).includes(roleInput as UserRole) ? (roleInput as UserRole) : "staff";
    const isActive = formData.get("isActive") === "true";

    if (id === admin.id && (role !== "admin" || !isActive)) {
      redirect("/settings?userError=You cannot remove your own admin access or disable your own account.");
    }

    await prisma.user.update({ where: { id }, data: { role, isActive } });
    revalidatePath("/settings");
    revalidatePath("/dashboard");
  }

  async function resetUserPassword(formData: FormData) {
    "use server";
    const admin = await requireAdmin();

    const id = String(formData.get("id") || "");
    const newPassword = String(formData.get("newPassword") || "");
    if (!id || newPassword.length < 8) {
      redirect("/settings?resetError=Password must be at least 8 characters.");
    }

    const target = await prisma.user.findUnique({ where: { id } });
    if (!target) {
      redirect("/settings?resetError=User not found.");
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);
    await prisma.user.update({ where: { id }, data: { passwordHash } });
    await prisma.auditLog.create({
      data: { action: "PasswordReset", entityType: "User", entityId: id, userId: admin.id, details: { targetUsername: target!.username } },
    });

    revalidatePath("/settings");
    redirect("/settings?resetSuccess=1");
  }

  async function changeOwnPassword(formData: FormData) {
    "use server";
    const { id: ownId } = await requireUser();

    const currentPassword = String(formData.get("currentPassword") || "");
    const newPassword = String(formData.get("newPassword") || "");
    const confirmPassword = String(formData.get("confirmPassword") || "");

    if (newPassword.length < 8) {
      redirect("/settings?pwError=New password must be at least 8 characters.");
    }
    if (newPassword !== confirmPassword) {
      redirect("/settings?pwError=New password and confirmation do not match.");
    }

    const me = await prisma.user.findUnique({ where: { id: ownId } });
    if (!me) return;

    const isValid = await bcrypt.compare(currentPassword, me.passwordHash);
    if (!isValid) {
      redirect("/settings?pwError=Current password is incorrect.");
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);
    await prisma.user.update({ where: { id: ownId }, data: { passwordHash } });
    await prisma.auditLog.create({ data: { action: "PasswordChange", entityType: "User", entityId: ownId, userId: ownId, details: {} } });

    redirect("/settings?pwSuccess=1");
  }

  const importDetails = lastImportLog?.details as { invalid?: boolean; summary?: ImportSummary } | null;

  return (
    <div>
      <PageHeader
        title="Settings"
        subtitle="Users, audit logs, and backup operations"
        help={
          <p>
            Manage who can log in and what they can do, change your own password, back up or restore the whole database,
            and review a log of recent system actions. Most of this section is read-only unless you&apos;re an admin.
          </p>
        }
      />

      <Card className="mb-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-1.5 text-lg font-semibold">
            Company details
            <InfoHelp size="sm" title="Company details">
              <p>Your business details printed on receipts, invoice PDFs and quotations: name, tagline, address, contact details, contact person, registration number, a footer note and an optional logo.</p>
              <p>Everything is optional. Anything left blank keeps the documents exactly as they look now. The logo must be a PNG or JPG, 2 MB or smaller (a wide logo on a white or transparent background prints best).</p>
            </InfoHelp>
          </h2>
          {!isAdmin ? <span className="text-xs text-slate-500">Only admins can change these.</span> : null}
        </div>
        {searchParams?.companySaved ? <p className="mb-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">Company details saved — receipts, invoices and quotations now use them.</p> : null}
        {searchParams?.companyError ? <p className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{searchParams.companyError}</p> : null}
        <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
          <form action={saveCompanyProfile} className="grid gap-3 sm:grid-cols-2">
            <FormSaving />
            {COMPANY_FIELDS.map((field) => (
              <label key={field.key} className={`grid gap-1 text-xs font-medium text-slate-600 ${field.multiline ? "sm:col-span-2" : ""}`}>
                {field.label} <span className="font-normal text-slate-400">(optional)</span>
                {field.multiline ? (
                  <textarea name={field.key} defaultValue={company[field.key] ?? ""} placeholder={field.placeholder} rows={2} disabled={!isAdmin} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm disabled:opacity-70" />
                ) : (
                  <input name={field.key} type={field.key === "email" ? "email" : "text"} defaultValue={company[field.key] ?? ""} placeholder={field.placeholder} disabled={!isAdmin} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm disabled:opacity-70" />
                )}
              </label>
            ))}
            <div className="grid gap-2 sm:col-span-2">
              <span className="text-xs font-medium text-slate-600">Logo <span className="font-normal text-slate-400">(optional · PNG or JPG, max 2 MB)</span></span>
              <div className="flex flex-wrap items-center gap-3">
                {companyLogoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={companyLogoUrl} alt="Current logo" className="h-12 max-w-[160px] rounded border border-slate-200 bg-white object-contain p-1" />
                ) : (
                  <span className="text-xs text-slate-500">No logo set</span>
                )}
                {isAdmin ? <input name="logo" type="file" accept="image/png,image/jpeg" className="w-full min-w-0 text-xs text-slate-600 file:mr-2 file:rounded-md file:border-0 file:bg-slate-200 file:px-2 file:py-1 file:text-xs" /> : null}
                {isAdmin && company.logoKey ? (
                  <label className="flex items-center gap-1.5 text-xs text-slate-600">
                    <input type="checkbox" name="removeLogo" value="1" /> Remove logo
                  </label>
                ) : null}
              </div>
            </div>
            {isAdmin ? (
              <div className="sm:col-span-2">
                <button className="btn btn-md btn-primary">Save company details</button>
              </div>
            ) : null}
          </form>
          <div>
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Preview (document header)</p>
            <div className="rounded-xl border border-slate-200 bg-white p-4 text-slate-900">
              <div className="mb-3 h-1.5 rounded bg-[#10233f]" />
              <div className="flex items-start gap-3">
                {companyLogoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={companyLogoUrl} alt="" className="h-10 max-w-[90px] object-contain" />
                ) : null}
                <div className="min-w-0">
                  <p className="text-lg font-bold text-[#10233f]">{company.name || "IStockPro"}</p>
                  <p className="text-xs text-slate-500">{company.tagline || "Inventory and retail management"}</p>
                  {companyContactLines(company).map((line) => (
                    <p key={line} className="text-[11px] text-slate-600">{line}</p>
                  ))}
                </div>
              </div>
              {company.footerNote ? <p className="mt-3 border-t border-slate-200 pt-2 text-center text-[11px] text-slate-500">{company.footerNote}</p> : null}
            </div>
          </div>
        </div>
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card className="min-w-0 xl:col-span-2">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="flex items-center gap-1.5 text-lg font-semibold">
              Users &amp; Roles
              <InfoHelp size="sm" title="Users &amp; Roles">
                Create staff accounts and set what each person can access — see the role descriptions above. Only admins can create users, change roles, or reset passwords.
              </InfoHelp>
            </h2>
            <span className="text-xs text-slate-600">{isAdmin ? "Admin access" : "Read-only"}</span>
          </div>

          <div className="mb-4 grid gap-2 sm:grid-cols-3">
            {ROLE_LEGEND.map((entry) => (
              <div key={entry.role} className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <p className="text-sm font-semibold text-slate-900">{entry.label}</p>
                <p className="mt-1 text-xs text-slate-600">{entry.description}</p>
              </div>
            ))}
          </div>

          {searchParams?.userError ? (
            <p className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{searchParams.userError}</p>
          ) : null}
          {searchParams?.userCreated ? (
            <p className="mb-3 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-900">User created.</p>
          ) : null}

          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <th className="px-2 py-2">Username</th>
                  <th className="px-2 py-2">Name</th>
                  <th className="px-2 py-2">Role</th>
                  <th className="px-2 py-2">Status</th>
                  {isAdmin ? <th className="px-2 py-2">Password</th> : null}
                </tr>
              </thead>
              <tbody>
                {users.map((user) => (
                  <tr key={user.id} className="border-b border-slate-200">
                    <td className="px-2 py-2">{user.username}{user.id === currentUserId ? <span className="ml-1 text-xs text-slate-500">(you)</span> : null}</td>
                    <td className="px-2 py-2">{user.name || "-"}</td>
                    {isAdmin ? (
                      <>
                        <td className="px-2 py-2" colSpan={2}>
                          <form action={updateUser} className="flex flex-wrap items-center gap-2">
                            <FormSaving />
                            <input type="hidden" name="id" value={user.id} />
                            <select name="role" defaultValue={user.role} className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm">
                              <option value="admin">Admin</option>
                              <option value="manager">Manager</option>
                              <option value="staff">Staff</option>
                            </select>
                            <label className="flex items-center gap-1.5 text-xs text-slate-700">
                              <input type="checkbox" name="isActive" value="true" defaultChecked={user.isActive} className="size-4" />
                              Active
                            </label>
                            <button type="submit" className="btn btn-xs btn-primary">Save</button>
                          </form>
                        </td>
                        <td className="px-2 py-2">
                          <form action={resetUserPassword} className="flex items-center gap-2">
                            <FormSaving />
                            <input type="hidden" name="id" value={user.id} />
                            <input name="newPassword" type="password" placeholder="New password" minLength={8} required className="w-32 min-w-0 rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs" />
                            <button type="submit" className="btn btn-xs btn-secondary">Reset</button>
                          </form>
                        </td>
                      </>
                    ) : (
                      <>
                        <td className="px-2 py-2">{user.role}</td>
                        <td className="px-2 py-2">{user.isActive ? "Active" : "Disabled"}</td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {isAdmin && (searchParams?.resetError || searchParams?.resetSuccess) ? (
            <p className={`mt-3 rounded-lg border px-3 py-2 text-sm ${searchParams.resetError ? "border-red-200 bg-red-50 text-red-800" : "border-green-200 bg-green-50 text-green-900"}`}>
              {searchParams.resetError || "Password reset."}
            </p>
          ) : null}

          {isAdmin ? (
            <div className="mt-4 border-t border-slate-200 pt-4">
              <h3 className="mb-3 text-base font-semibold">Add User</h3>
              <form action={createUser} className="grid gap-3 md:grid-cols-3 xl:grid-cols-5">
                <FormSaving />
                <input name="name" placeholder="Full name (optional)" className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
                <input name="username" placeholder="Username" required className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
                <input name="email" type="email" placeholder="Email (optional)" className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
                <input name="password" type="password" placeholder="Password (min 8 chars)" required minLength={8} className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
                <select name="role" defaultValue="staff" className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm">
                  <option value="staff">Staff</option>
                  <option value="manager">Manager</option>
                  <option value="admin">Admin</option>
                </select>
                <button type="submit" className="btn btn-md btn-primary md:col-span-3 xl:col-span-5">Create User</button>
              </form>
            </div>
          ) : null}
        </Card>

        <Card className="min-w-0 xl:col-span-2">
          <h2 className="mb-3 flex items-center gap-1.5 text-lg font-semibold">
            My Account
            <InfoHelp size="sm" title="My Account">
              Change the password for the account you&apos;re currently signed in as. You&apos;ll need to enter your current password first.
            </InfoHelp>
          </h2>
          <p className="mb-3 text-sm text-slate-600">Signed in as <span className="font-medium text-slate-800">{session?.user?.username}</span>. Change your own password below.</p>
          {searchParams?.pwError ? (
            <p className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{searchParams.pwError}</p>
          ) : null}
          {searchParams?.pwSuccess ? (
            <p className="mb-3 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-900">Password changed.</p>
          ) : null}
          <form action={changeOwnPassword} className="grid gap-3 md:grid-cols-3">
            <FormSaving />
            <label className="grid min-w-0 gap-1 text-sm text-slate-700">
              Current password
              <input name="currentPassword" type="password" required className="w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
            </label>
            <label className="grid min-w-0 gap-1 text-sm text-slate-700">
              New password
              <input name="newPassword" type="password" required minLength={8} className="w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
            </label>
            <label className="grid min-w-0 gap-1 text-sm text-slate-700">
              Confirm new password
              <input name="confirmPassword" type="password" required minLength={8} className="w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm" />
            </label>
            <button type="submit" className="btn btn-md btn-primary md:col-span-3">Change Password</button>
          </form>
        </Card>

        <Card className="min-w-0 xl:col-span-2">
          <h2 className="mb-3 flex items-center gap-1.5 text-lg font-semibold">
            Database Backup
            <InfoHelp size="sm" title="Database Backup">
              Download a .zip with every business record and every image (payment slips, receipts, logo), or import one back in. Imports are additive only — anything that already exists (matched by ID, IMEI, SKU, etc.) is left untouched, so importing is always safe to re-run.
            </InfoHelp>
          </h2>
          <p className="mb-3 text-sm text-slate-600">
            Download Backup saves one .zip file with every business record (inventory, lots and accessory batches, sales, payments, quotations, customers,
            suppliers, expenses, company details, item comments, price history) plus every image and document — payment slips, expense and tax receipts and the company logo.
            User accounts and passwords are never included. Importing that file elsewhere — or back into this system — only ever adds records that
            don&apos;t already exist (matched by ID and by natural keys like IMEI, SKU, or lot/sale/invoice number); anything that already exists is left
            untouched, so re-importing the same backup, or importing into a system with overlapping data, can never overwrite or duplicate a record.
            Archived records are exported and restored in their archived state, so they stay excluded from reports either way.
          </p>
          {isAdmin ? (
            <div className="grid gap-3">
              <a href="/api/backup/export" className="btn btn-md btn-primary">
                Download Backup (records + images, .zip)
              </a>
              <p className="-mt-1 text-xs text-slate-500">
                Large backups can take up to a minute to prepare. Need just the records?{" "}
                <a href="/api/backup/export?format=json" className="underline">Download records only (.json)</a>
              </p>
              <BackupImport />
            </div>
          ) : (
            <p className="text-sm text-slate-600">Only admins can export or import backups.</p>
          )}

          {searchParams?.imported && importDetails ? (
            importDetails.invalid ? (
              <p className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">That file isn&apos;t a valid backup export.</p>
            ) : (
              <div className="mt-3 rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-900">
                <p className="mb-2 font-medium">Import complete</p>
                <div className="grid gap-1">
                  {importDetails.summary
                    ?.filter((row) => row.created > 0 || row.skipped > 0 || row.errors > 0)
                    .map((row) => (
                      <p key={row.entity} className="flex justify-between gap-2 text-xs">
                        <span className="capitalize">{row.entity}</span>
                        <span>{row.created} added · {row.skipped} already existed{row.errors ? ` · ${row.errors} failed` : ""}</span>
                      </p>
                    ))}
                  {!importDetails.summary?.some((row) => row.created > 0 || row.skipped > 0 || row.errors > 0) ? <p className="text-xs">No records found in that file.</p> : null}
                </div>
              </div>
            )
          ) : null}
        </Card>
      </div>

      <Card className="mt-4">
        <h2 className="mb-3 flex items-center gap-1.5 text-lg font-semibold">
          Recent Audit Logs
          <InfoHelp size="sm" title="Recent Audit Logs">
            A running record of sensitive actions — password resets, changes, and backup imports — with who did them and when.
          </InfoHelp>
        </h2>
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                <th className="px-2 py-2">When</th>
                <th className="px-2 py-2">Action</th>
                <th className="px-2 py-2">Entity</th>
                <th className="px-2 py-2">User</th>
              </tr>
            </thead>
            <tbody>
              {auditLogs.map((log) => (
                <tr key={log.id} className="border-b border-slate-200">
                  <td className="px-2 py-2">{log.createdAt.toISOString().slice(0, 19).replace("T", " ")}</td>
                  <td className="px-2 py-2">{log.action}</td>
                  <td className="px-2 py-2">{log.entityType}</td>
                  <td className="px-2 py-2">{log.user?.username || "system"}</td>
                </tr>
              ))}
              {!auditLogs.length ? (
                <tr>
                  <td className="px-2 py-4 text-slate-600" colSpan={4}>
                    No audit logs yet.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
