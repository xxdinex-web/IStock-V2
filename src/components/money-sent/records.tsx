import type { ReactNode } from "react";
import Link from "next/link";
import { Link2 } from "lucide-react";
import type { Prisma } from "@prisma/client";
import { EntityDeleteButton, EntityEditButton, type EditorField } from "@/components/ui/entity-editor";
import { PicksDialog } from "@/components/money-sent/picks-dialog";
import { SlipsDialog } from "@/components/money-sent/slips-dialog";
import { formatMoney } from "@/lib/currency";
import { addMoneySlips, deleteMoneyRecord, listMoneyPicks, removeMoneySlip, saveMoneyPicks, startSlipUpload, updateMoneyRecord, uploadSlipDirect, type PickTarget } from "@/lib/money-transfer-actions";
import { CURRENCIES, formatForeign, formatRate, type LinkedSet } from "@/lib/money-transfers";
import { prisma } from "@/lib/prisma";
import { getSignedDownloadUrl, isStorageKey } from "@/lib/storage";

// The lists of money sent and received, and the buttons on records and groups. Shared by the
// Money Sent & Received page and the page of one group.

export const HEAD = "border-b border-slate-200 text-left text-xs font-semibold uppercase tracking-wide text-slate-500";
export const dayOf = (date: Date) => date.toISOString().slice(0, 10);
export const joined = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(" · ");
export const groupUrl = (id: string, view?: "sent" | "received") => `/money-sent/groups/${id}${view ? `?view=${view}` : ""}`;
export const slipApi = { start: startSlipUpload, direct: uploadSlipDirect };
export const currencyOptions = CURRENCIES.map((option) => ({ value: option.code as string, label: `${option.code} — ${option.name}` }));

type Kind = "sent" | "received" | "group";
type Paging = { skip: number; take: number };
type GroupRow = { id: string; name: string; note: string | null; from: string; to: string; sentCount: number; receivedCount: number };
/** A sent or a received, ready to show: both lists have the same columns. */
export type Row = { id: string; day: string; amount: number; amountText: string; links: string[]; rate: string; name: string | null; account: string | null; about: string; group: { id: string; name: string } | null; actions: ReactNode };

const liveSlips = { where: { deletedAt: null }, orderBy: { createdAt: "asc" as const } };
const binNote = "It goes to the Recycle Bin with its links and slips, and can be restored for 30 days.";
const directionOf = (sort: string) => (sort === "oldest" || sort === "amount-asc" || sort === "name" ? ("asc" as const) : ("desc" as const));
const rateOf = (set: LinkedSet | undefined) => (!set ? "—" : set.row ? `${set.row.currency} ${formatRate(set.row.lkrAmount / set.row.foreignAmount)}` : "Mixed currencies");

/** Lists and buttons for the signed-in user (the username goes into the password popups). */
export function moneyRecords(username: string | undefined, sets: LinkedSet[]) {
  const linkedSent = new Map(sets.flatMap((set) => set.sentIds.map((id) => [id, set] as const)));
  const linkedReceived = new Map(sets.flatMap((set) => set.receivedIds.map((id) => [id, set] as const)));

  const picks = (target: PickTarget, label: string, title: string, subtitle: string, help: string) => (
    <PicksDialog
      target={target}
      title={title}
      subtitle={subtitle}
      help={help}
      username={username}
      list={listMoneyPicks}
      save={saveMoneyPicks}
      label={
        <>
          <Link2 /> {label}
        </>
      }
    />
  );
  // Every field is sensitive here: any edit is reviewed, needs the password and is audited.
  const editButton = (kind: Kind, id: string, title: string, subtitle: string, fields: EditorField[]) => (
    <EntityEditButton title={title} subtitle={subtitle} hidden={{ kind, id }} action={updateMoneyRecord} username={username} fields={fields.map((field) => ({ ...field, sensitive: true }))} />
  );
  const deleteButton = (kind: Kind, id: string, title: string, consequences: string[], kept?: string[], redirectTo?: string) => (
    <EntityDeleteButton title={title} sensitive username={username} fields={{ kind, id }} action={deleteMoneyRecord} consequences={consequences} kept={kept} redirectTo={redirectTo} />
  );
  const slipsButton = async (kind: "sent" | "received", id: string, title: string, slips: { id: string; fileName: string; fileUrl: string }[]) => {
    const links = await Promise.all(slips.map(async (slip) => ({ id: slip.id, name: slip.fileName, url: isStorageKey(slip.fileUrl) ? await getSignedDownloadUrl(slip.fileUrl) : slip.fileUrl })));
    return <SlipsDialog kind={kind} id={id} title={title} slips={links} api={slipApi} username={username} addAction={addMoneySlips} removeAction={removeMoneySlip} />;
  };

  const listSent = async (where: Prisma.MoneySentWhereInput, sort: string, paging: Paging): Promise<Row[]> => {
    const direction = directionOf(sort);
    const byName = { sort: direction, nulls: "last" as const };
    const records = await prisma.moneySent.findMany({
      where,
      ...paging,
      orderBy: [sort.startsWith("amount") ? { lkrAmount: direction } : sort === "name" ? { recipientName: byName } : { sentDate: direction }, { createdAt: "desc" }, { id: "asc" }],
      include: { slips: liveSlips, group: true, links: { where: { received: { deletedAt: null } }, include: { received: true }, orderBy: { createdAt: "asc" } } },
    });
    return Promise.all(
      records.map(async (record) => {
        const title = `${formatMoney(record.lkrAmount)} sent ${dayOf(record.sentDate)}`;
        return {
          id: record.id,
          day: dayOf(record.sentDate),
          amount: Number(record.lkrAmount),
          amountText: formatMoney(record.lkrAmount),
          links: record.links.map(({ received }) => `${formatForeign(Number(received.foreignAmount), received.currency)} (${dayOf(received.receivedDate)})`),
          rate: rateOf(linkedSent.get(record.id)),
          name: record.recipientName,
          account: record.recipientAccount,
          about: joined(record.reference, record.note),
          group: record.group && !record.group.deletedAt ? record.group : null,
          actions: (
            <div className="flex flex-wrap gap-1.5">
              {picks({ owner: "sent", id: record.id, pick: "received" }, record.links.length ? `Linked (${record.links.length})` : "Link", "Link to money received", title, "Tick everything received abroad that this payment was for.")}
              {await slipsButton("sent", record.id, title, record.slips)}
              {editButton("sent", record.id, "Edit money sent", title, [
                { name: "lkrAmount", label: "Sent in LKR", value: String(Number(record.lkrAmount)), type: "number", money: true, required: true },
                { name: "sentDate", label: "Date sent", value: dayOf(record.sentDate), type: "date", required: true },
                { name: "recipientName", label: "Recipient", value: record.recipientName ?? "" },
                { name: "recipientAccount", label: "Bank account", value: record.recipientAccount ?? "" },
                { name: "reference", label: "Reference", value: record.reference ?? "" },
                { name: "note", label: "Note", value: record.note ?? "", type: "textarea" },
              ])}
              {deleteButton("sent", record.id, "Delete this money sent?", [`${title} is removed from the totals, charts and rates.`, binNote], record.links.length ? [`The linked money received (${record.links.length}).`] : undefined)}
            </div>
          ),
        };
      })
    );
  };

  const listReceived = async (where: Prisma.MoneyReceivedWhereInput, sort: string, paging: Paging): Promise<Row[]> => {
    const direction = directionOf(sort);
    const byName = { sort: direction, nulls: "last" as const };
    const records = await prisma.moneyReceived.findMany({
      where,
      ...paging,
      // Amounts only compare within one currency, so they're ordered per currency.
      orderBy: [...(sort.startsWith("amount") ? [{ currency: "asc" as const }, { foreignAmount: direction }] : [sort === "name" ? { payerName: byName } : { receivedDate: direction }]), { createdAt: "desc" }, { id: "asc" }],
      include: { slips: liveSlips, group: true, links: { where: { sent: { deletedAt: null } }, include: { sent: true }, orderBy: { createdAt: "asc" } } },
    });
    return Promise.all(
      records.map(async (record) => {
        const amountText = formatForeign(Number(record.foreignAmount), record.currency);
        const title = `${amountText} received ${dayOf(record.receivedDate)}`;
        return {
          id: record.id,
          day: dayOf(record.receivedDate),
          amount: Number(record.foreignAmount),
          amountText,
          links: record.links.map(({ sent }) => `${formatMoney(sent.lkrAmount)} (${dayOf(sent.sentDate)})`),
          rate: rateOf(linkedReceived.get(record.id)),
          name: record.payerName,
          account: record.payerAccount,
          about: joined(record.reference, record.note),
          group: record.group && !record.group.deletedAt ? record.group : null,
          actions: (
            <div className="flex flex-wrap gap-1.5">
              {picks({ owner: "received", id: record.id, pick: "sent" }, record.links.length ? `Linked (${record.links.length})` : "Link", "Link to money sent", title, "Tick every LKR payment that was made for this money.")}
              {await slipsButton("received", record.id, title, record.slips)}
              {editButton("received", record.id, "Edit money received", title, [
                { name: "currency", label: "Currency", value: record.currency, type: "select", options: currencyOptions, required: true },
                { name: "foreignAmount", label: "Amount received", value: String(Number(record.foreignAmount)), type: "number", required: true },
                { name: "receivedDate", label: "Date received", value: dayOf(record.receivedDate), type: "date", required: true },
                { name: "payerName", label: "Received from", value: record.payerName ?? "" },
                { name: "payerAccount", label: "Account received in", value: record.payerAccount ?? "" },
                { name: "reference", label: "Reference", value: record.reference ?? "" },
                { name: "note", label: "Note", value: record.note ?? "", type: "textarea" },
              ])}
              {deleteButton("received", record.id, "Delete this money received?", [`${title} is removed from the totals and rates.`, binNote], record.links.length ? [`The linked money sent (${record.links.length}).`] : undefined)}
            </div>
          ),
        };
      })
    );
  };

  const groupActions = (row: GroupRow, redirectTo?: string) => {
    const help = `Only records dated ${row.from} to ${row.to} that aren't in another group can be added.`;
    return (
      <>
        {picks({ owner: "group", id: row.id, pick: "sent" }, "Choose sent", "Money sent in this group", row.name, help)}
        {picks({ owner: "group", id: row.id, pick: "received" }, "Choose received", "Money received in this group", row.name, help)}
        {editButton("group", row.id, "Edit group", row.name, [
          { name: "name", label: "Group name", value: row.name, required: true, wide: true },
          { name: "fromDate", label: "First day", value: row.from, type: "date", required: true },
          { name: "toDate", label: "Last day", value: row.to, type: "date", required: true },
          { name: "note", label: "Note", value: row.note ?? "", type: "textarea" },
        ])}
        {deleteButton("group", row.id, `Delete the group "${row.name}"?`, ["The group goes to the Recycle Bin and can be restored for 30 days."], [`Its ${row.sentCount} sent and ${row.receivedCount} received records. They just aren't grouped any more.`], redirectTo)}
      </>
    );
  };

  return { listSent, listReceived, groupActions };
}

const linkText = (row: Row) => (row.links.length ? <span className="break-words">{row.links.join(", ")}</span> : <span className="text-amber-700">Not linked yet</span>);

export function RecordsList({ kind, rows, empty, list, showGroup = true }: { kind: "sent" | "received"; rows: Row[]; empty: string; list: boolean; showGroup?: boolean }) {
  const groupTag = (row: Row) =>
    showGroup && row.group ? (
      <Link href={groupUrl(row.group.id)} className="inline-block max-w-full truncate rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700 hover:underline">
        {row.group.name}
      </Link>
    ) : null;
  return (
    <>
      {/* Phones and tablets: one card per record with every figure on screen; wide screens: the table, or cards in grid view. */}
      <ul className={`grid gap-3 text-sm md:grid-cols-2 ${list ? "xl:hidden" : "xl:grid-cols-3"}`} data-testid="transfer-list">
        {rows.map((row) => (
          <li key={row.id} className="grid min-w-0 content-start gap-2 rounded-xl border border-slate-200 p-3">
            <div className="flex items-start justify-between gap-3">
              <span className="min-w-0 font-semibold text-slate-900">{row.amountText}</span>
              <span className="shrink-0 text-xs text-slate-500">{row.day}</span>
            </div>
            <p className="min-w-0 text-xs text-slate-600">
              {row.links.length ? (kind === "sent" ? "For " : "Paid with ") : ""}
              {linkText(row)}
              {row.links.length ? ` · rate ${row.rate}` : ""}
            </p>
            {joined(row.name, row.account, row.about) ? <p className="break-words text-xs text-slate-600">{joined(row.name, row.account, row.about)}</p> : null}
            {showGroup && row.group ? <div className="min-w-0">{groupTag(row)}</div> : null}
            {row.actions}
          </li>
        ))}
        {!rows.length ? <li className="text-slate-600">{empty}</li> : null}
      </ul>
      <div className={`hidden overflow-x-auto ${list ? "xl:block" : ""}`} data-testid="transfer-table">
        <table className="min-w-full text-sm">
          <thead>
            <tr className={HEAD}>
              <th className="px-2 py-2">Date</th>
              <th className="px-2 py-2 text-right">{kind === "sent" ? "LKR sent" : "Received"}</th>
              <th className="px-2 py-2">{kind === "sent" ? "Received for it" : "LKR sent for it"}</th>
              <th className="px-2 py-2 text-right">Rate</th>
              <th className="px-2 py-2">{kind === "sent" ? "Recipient" : "Received from"}</th>
              <th className="px-2 py-2">Reference / note</th>
              <th className="px-2 py-2">Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-b border-slate-200 align-top">
                <td className="whitespace-nowrap px-2 py-2">{row.day}</td>
                <td className="whitespace-nowrap px-2 py-2 text-right font-medium" data-sort={row.amount}>{row.amountText}</td>
                <td className="wrap-cell px-2 py-2">{linkText(row)}</td>
                <td className="whitespace-nowrap px-2 py-2 text-right">{row.rate}</td>
                <td className="px-2 py-2">
                  {row.name || (row.account ? "" : "-")}
                  {row.account ? <span className="block text-xs text-slate-500">{row.account}</span> : null}
                </td>
                <td className="wrap-cell px-2 py-2">
                  {row.about || (showGroup && row.group ? "" : "-")} {groupTag(row)}
                </td>
                <td className="px-2 py-2">{row.actions}</td>
              </tr>
            ))}
            {!rows.length ? (
              <tr>
                <td colSpan={7} className="px-2 py-5 text-slate-600">
                  {empty}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </>
  );
}
