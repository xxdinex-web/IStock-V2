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
import { LayoutSwitch } from "@/components/ui/layout-switch";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";

const FIELD = "w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";
const FIELD_LABEL = "grid min-w-0 gap-1 text-xs font-medium text-slate-600";
const TONE = { Edited: "bg-amber-50 text-amber-800 ring-amber-200", Deleted: "bg-red-50 text-red-800 ring-red-200", Restored: "bg-emerald-50 text-emerald-800 ring-emerald-200" };
const WHEN = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Colombo" });
// Two kinds were renamed; their old rows still show under "All records".
const ENTITIES = Object.entries(AUDIT_ENTITIES).filter(([key]) => !key.startsWith("MoneyTransfer"));

// Read-only on purpose: nothing in the app edits or deletes an audit row before its 30 days are over.
export default async function AuditPage({ searchParams }: { searchParams: { action?: string; entity?: string; user?: string; layout?: string; page?: string; pageSize?: string } }) {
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
  const list = searchParams.layout !== "grid";
  const page = parsePage(searchParams.page);
  const pageSize = parsePageSize(searchParams.pageSize);
  const [users, { total, rows }] = await Promise.all([prisma.user.findMany({ orderBy: { username: "asc" }, select: { id: true, name: true, username: true } }), loadAudit({ action, entity, userId }, page, pageSize)]);
  const query: Record<string, string> = { ...(action ? { action } : {}), ...(entity ? { entity } : {}), ...(userId ? { user: userId } : {}), ...(list ? {} : { layout: "grid" }) };
  const layoutUrl = (layout: string) => `/audit?${new URLSearchParams({ ...query, layout, page: String(page), pageSize: String(pageSize) })}`;
  const badge = (row: (typeof rows)[number]) => <span className={`rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${TONE[row.action]}`}>{row.action}</span>;
  const changed = (change: (typeof rows)[number]["changes"][number]) => (
    <>
      <span className="min-w-0 break-words text-slate-500 line-through decoration-slate-300">{change.before || "empty"}</span>
      <ArrowRight className="size-3.5 shrink-0 text-slate-400" aria-label="changed to" />
      <span className="min-w-0 break-words font-semibold text-slate-900">{change.after || "empty"}</span>
    </>
  );
  const nothing = `Nothing matches in the last ${SOFT_DELETE_RETENTION_DAYS} days.`;

  return (
    <div>
      {header}
      <Card className="mb-4">
        <form method="get" key={`${action}|${entity}|${userId}|${list}`} className="grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {list ? null : <input type="hidden" name="layout" value="grid" />}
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
              <Link href={list ? "/audit" : "/audit?layout=grid"} className="btn btn-md btn-secondary">
                Clear
              </Link>
            ) : null}
          </div>
        </form>
      </Card>

      <Card>
        <LayoutSwitch list={list} listHref={layoutUrl("list")} gridHref={layoutUrl("grid")} />
        {list ? (
          <div className="hidden overflow-x-auto xl:block" data-testid="audit-table">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                  <th className="px-2 py-2">When</th>
                  <th className="px-2 py-2">Action</th>
                  <th className="px-2 py-2">Record</th>
                  <th className="px-2 py-2">Details</th>
                  <th className="px-2 py-2">Person</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} className="border-b border-slate-200 align-top">
                    <td className="whitespace-nowrap px-2 py-2" data-sort={row.at.getTime()}>{WHEN.format(row.at)}</td>
                    <td className="px-2 py-2">{badge(row)}</td>
                    <td className="max-w-64 break-words px-2 py-2">
                      <span className="block font-medium text-slate-900">{row.entity}</span>
                      {row.record ? <span className="block text-xs text-slate-500">{row.record}</span> : null}
                    </td>
                    <td className="max-w-xl break-words px-2 py-2">
                      {row.changes.map((change, index) => (
                        <div key={index} className="flex min-w-0 flex-wrap items-center gap-x-2">
                          <span className="text-slate-500">{change.field}:</span> {changed(change)}
                        </div>
                      ))}
                      {row.facts.length ? <p className="text-slate-700">{row.facts.map((fact) => `${fact.field}: ${fact.value}`).join(" · ")}</p> : null}
                      {!row.changes.length && !row.facts.length ? "—" : null}
                    </td>
                    <td className="px-2 py-2">{row.who}</td>
                  </tr>
                ))}
                {!rows.length ? (
                  <tr>
                    <td colSpan={5} className="px-2 py-5 text-slate-600">
                      {nothing}
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        ) : null}
        <ul className={`grid gap-4 ${list ? "xl:hidden" : "xl:grid-cols-2"}`} data-testid="audit-list">
          {rows.map((row) => (
            <li key={row.id} className="grid min-w-0 content-start gap-2 rounded-xl border border-slate-200 p-4 text-sm">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {badge(row)}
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
                        {changed(change)}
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
          {!rows.length ? <li className="text-sm text-slate-600">{nothing}</li> : null}
        </ul>
      </Card>
      <Pagination page={page} pageSize={pageSize} total={total} query={query} />
    </div>
  );
}
