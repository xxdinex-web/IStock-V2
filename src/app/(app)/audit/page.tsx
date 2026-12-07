import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { currentUser, requireUser } from "@/lib/session";
import { prisma } from "@/lib/prisma";
import { canViewCost } from "@/lib/rbac";
import { loadAudit } from "@/lib/audit-data";
import { AUDIT_ENTITIES, AUDIT_FILTERS } from "@/lib/audit-view";
import { parsePage, parsePageSize } from "@/lib/pagination";
import { SOFT_DELETE_RETENTION_DAYS } from "@/lib/purge";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";

const FIELD = "w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
const FIELD_LABEL = "grid min-w-0 gap-1 text-xs font-medium text-slate-600";
const TONE = { Edited: "bg-amber-50 text-amber-800 ring-amber-200", Deleted: "bg-red-50 text-red-800 ring-red-200", Restored: "bg-emerald-50 text-emerald-800 ring-emerald-200" };
const WHEN = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Colombo" });
// Two kinds were renamed; their old rows still show under "All records".
const ENTITIES = Object.entries(AUDIT_ENTITIES).filter(([key]) => !key.startsWith("MoneyTransfer"));

// Read-only on purpose: nothing in the app edits or deletes an audit row before its 30 days are over.
export default async function AuditPage({ searchParams }: { searchParams: { action?: string; entity?: string; user?: string; page?: string; pageSize?: string } }) {
  await requireUser();
  const viewer = await currentUser();
  const header = (
    <PageHeader
      title="Audit"
      subtitle={`Who changed, deleted or restored what in the last ${SOFT_DELETE_RETENTION_DAYS} days`}
      help={
        <p>
          Every sensitive edit is listed with the value before and after it, and every delete with what was deleted. Entries can&apos;t be edited or removed here; each one disappears by itself after {SOFT_DELETE_RETENTION_DAYS} days. Password
          changes and logins are never shown.
        </p>
      }
    />
  );
  if (!canViewCost(viewer?.role)) {
    return (
      <div>
        {header}
        <Card>
          <p className="text-sm text-slate-600">Only admins and managers can view the audit.</p>
        </Card>
      </div>
    );
  }

  const action = searchParams.action && searchParams.action in AUDIT_FILTERS ? searchParams.action : "";
  const entity = searchParams.entity && AUDIT_ENTITIES[searchParams.entity] ? searchParams.entity : "";
  const userId = searchParams.user || "";
  const page = parsePage(searchParams.page);
  const pageSize = parsePageSize(searchParams.pageSize);
  const [users, { total, rows }] = await Promise.all([prisma.user.findMany({ orderBy: { username: "asc" }, select: { id: true, name: true, username: true } }), loadAudit({ action, entity, userId }, page, pageSize)]);

  return (
    <div>
      {header}
      <Card className="mb-4">
        <form method="get" key={`${action}|${entity}|${userId}`} className="grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <label className={FIELD_LABEL}>
            Action
            <select name="action" defaultValue={action} className={FIELD}>
              <option value="">All actions</option>
              <option value="edited">Edited</option>
              <option value="deleted">Deleted</option>
              <option value="restored">Restored</option>
            </select>
          </label>
          <label className={FIELD_LABEL}>
            Record
            <select name="entity" defaultValue={entity} className={FIELD}>
              <option value="">All records</option>
              {ENTITIES.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className={FIELD_LABEL}>
            Person
            <select name="user" defaultValue={userId} className={FIELD}>
              <option value="">Everyone</option>
              {users.map((user) => (
                <option key={user.id} value={user.id}>
                  {user.name || user.username}
                </option>
              ))}
            </select>
          </label>
          <div className="flex gap-2">
            <button className="btn btn-md btn-primary flex-1">Apply</button>
            {action || entity || userId ? (
              <Link href="/audit" className="btn btn-md btn-secondary">
                Clear
              </Link>
            ) : null}
          </div>
        </form>
      </Card>

      <Card>
        <ul className="grid gap-4" data-testid="audit-list">
          {rows.map((row) => (
            <li key={row.id} className="grid gap-2 border-b border-slate-200 pb-4 text-sm last:border-0 last:pb-0">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className={`rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${TONE[row.action]}`}>{row.action}</span>
                <span className="min-w-0 break-words font-medium text-slate-900">
                  {row.entity}
                  {row.record ? `: ${row.record}` : ""}
                </span>
                <span className="text-xs text-slate-500 sm:ml-auto">
                  {row.who} · {WHEN.format(row.at)}
                </span>
              </div>
              {row.changes.length ? (
                <dl className="grid gap-1.5">
                  {row.changes.map((change, index) => (
                    <div key={index} className="grid gap-x-3 sm:grid-cols-[10rem_minmax(0,1fr)]">
                      <dt className="text-slate-500">{change.field}</dt>
                      <dd className="flex min-w-0 flex-wrap items-center gap-x-2">
                        <span className="min-w-0 break-words text-slate-500 line-through decoration-slate-300">{change.before || "empty"}</span>
                        <ArrowRight className="size-3.5 shrink-0 text-slate-400" aria-label="changed to" />
                        <span className="min-w-0 break-words font-semibold text-slate-900">{change.after || "empty"}</span>
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : null}
              {row.facts.length ? (
                <dl className="grid gap-1">
                  {row.facts.map((fact, index) => (
                    <div key={index} className="grid gap-x-3 sm:grid-cols-[10rem_minmax(0,1fr)]">
                      <dt className="text-slate-500">{fact.field}</dt>
                      <dd className="min-w-0 break-words text-slate-700">{fact.value}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
            </li>
          ))}
          {!rows.length ? <li className="text-sm text-slate-600">Nothing matches in the last {SOFT_DELETE_RETENTION_DAYS} days.</li> : null}
        </ul>
      </Card>
      <Pagination page={page} pageSize={pageSize} total={total} query={{ ...(action ? { action } : {}), ...(entity ? { entity } : {}), ...(userId ? { user: userId } : {}) }} />
    </div>
  );
}
