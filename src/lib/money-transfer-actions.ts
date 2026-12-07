"use server";

import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { auditChange, diffFields, requireReauthWhen } from "@/lib/entity-guard";
import { SIGNED_OUT, currentUser } from "@/lib/session";
import { logAppError, summarizeFormData } from "@/lib/error-log";
import { buildKey, fileExists, getSignedUploadUrl, uploadFile } from "@/lib/storage";
import { DIRECT_SLIP_BYTES, dayRange, formatForeign, isDay, isSlipKey, MAX_SLIPS, parseGroupInput, parseReceivedInput, parseSentInput, SLIP_FOLDER, slipContentType, slipError, sriLankaToday } from "@/lib/money-transfers";
import { formatMoney } from "@/lib/currency";

type Result = { ok: true } | { ok: false; error: string };
type Slip = { fileUrl: string; fileName: string };
type Tx = Prisma.TransactionClient;
type Kind = "sent" | "received" | "group";

// What each kind is called in the audit log (src/lib/audit-view.ts).
const ENTITY = { sent: "MoneySent", received: "MoneyReceived", group: "MoneyGroup" } as const;
const GONE = { ok: false as const, error: "This record no longer exists." };
const INTERNAL = ["id", "submissionKey", "createdById", "groupId", "deletedAt", "createdAt", "updatedAt"];
const CHANGED = "Someone else changed this at the same moment. Reload the page and try again.";

/** Undoes the transaction and shows its message (anything else thrown is an unexpected error). */
class Refused extends Error {}

const kindOf = (formData: FormData): Kind => {
  const kind = formData.get("kind");
  return kind === "received" || kind === "group" ? kind : "sent";
};
const dayOf = (date: Date) => date.toISOString().slice(0, 10);
const sentLabel = (row: { lkrAmount: unknown; sentDate: Date }) => `${formatMoney(Number(row.lkrAmount))} (${dayOf(row.sentDate)})`;
const receivedLabel = (row: { foreignAmount: unknown; currency: string; receivedDate: Date }) => `${formatForeign(Number(row.foreignAmount), row.currency)} (${dayOf(row.receivedDate)})`;

/** Failures come back as a message (the form stays filled in) and land in the Error Log. */
async function guarded<T>(where: string, formData: FormData | null, run: () => Promise<T>): Promise<T | { ok: false; error: string }> {
  const started = Date.now();
  try {
    return await run();
  } catch (error) {
    if (error instanceof Refused) return { ok: false, error: error.message };
    const ref = await logAppError("server-action", { where: `money-sent: ${where}`, error, input: summarizeFormData(formData), durationMs: Date.now() - started });
    return { ok: false, error: `That didn't work — please try again${ref ? ` (error ref ${ref})` : ""}.` };
  }
}

function refresh() {
  for (const path of ["/money-sent", "/dashboard", "/recycle-bin"]) revalidatePath(path);
  revalidatePath("/money-sent/groups/[id]", "page");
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
async function readSlips(formData: FormData, prefix = ""): Promise<{ ok: true; slips: Slip[] } | { ok: false; error: string }> {
  const keys = formData.getAll(`${prefix}slipKey`).map(String);
  const names = formData.getAll(`${prefix}slipName`).map(String);
  if (keys.length > MAX_SLIPS) return { ok: false, error: `Attach at most ${MAX_SLIPS} slips.` };
  if (!keys.every(isSlipKey)) return { ok: false, error: "One of the slips isn't valid — attach it again." };
  const present = await Promise.all(keys.map((key) => fileExists(key)));
  if (present.includes(false)) return { ok: false, error: "One of the slips didn't finish uploading — attach it again." };
  return { ok: true, slips: keys.map((fileUrl, index) => ({ fileUrl, fileName: (names[index] || "Slip").slice(0, 200) })) };
}

const submissionKeyOf = (formData: FormData) => String(formData.get("submissionKey") || "").slice(0, 100) || null;
const isDuplicate = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";

async function groupFor(tx: Tx, groupId: string, days: string[]) {
  if (!groupId) return null;
  const group = await tx.moneyGroup.findFirst({ where: { id: groupId, deletedAt: null } });
  if (!group) throw new Refused("That group no longer exists. Choose another one.");
  if (days.some((day) => day < dayOf(group.fromDate) || day > dayOf(group.toDate))) throw new Refused(`The date is outside the group "${group.name}" (${dayOf(group.fromDate)} to ${dayOf(group.toDate)}).`);
  return group.id;
}

/** Records money sent, money received, or both at once (then they're linked). */
export async function createMoneyRecord(formData: FormData): Promise<Result> {
  const user = await currentUser();
  if (!user) return SIGNED_OUT;
  const mode = String(formData.get("mode") || "");
  if (!["both", "sent", "received"].includes(mode)) return { ok: false, error: "Choose what to record." };
  // Both sides have a reference and a note, so the form names them sent_note, received_note…
  const read = (prefix: string) => (name: string) => formData.get(name === "reference" || name === "note" ? `${prefix}_${name}` : name);
  const sent = mode === "received" ? null : parseSentInput(read("sent"), sriLankaToday());
  if (sent && !sent.ok) return sent;
  const received = mode === "sent" ? null : parseReceivedInput(read("received"), sriLankaToday());
  if (received && !received.ok) return received;
  return guarded("createMoneyRecord", formData, async () => {
    const sentSlips = await readSlips(formData, "sent_");
    if (!sentSlips.ok) return sentSlips;
    const receivedSlips = await readSlips(formData, "received_");
    if (!receivedSlips.ok) return receivedSlips;
    const submissionKey = submissionKeyOf(formData);
    try {
      await prisma.$transaction(async (tx) => {
        const days = [sent?.data.sentDate, received?.data.receivedDate].filter((day): day is string => Boolean(day));
        const common = { submissionKey, createdById: user.id, groupId: await groupFor(tx, String(formData.get("groupId") || ""), days) };
        const sentRow = sent ? await tx.moneySent.create({ data: { ...sent.data, ...common, sentDate: new Date(sent.data.sentDate), slips: { create: sentSlips.slips } } }) : null;
        const receivedRow = received ? await tx.moneyReceived.create({ data: { ...received.data, ...common, receivedDate: new Date(received.data.receivedDate), slips: { create: receivedSlips.slips } } }) : null;
        if (sentRow && receivedRow) await tx.moneyLink.create({ data: { sentId: sentRow.id, receivedId: receivedRow.id } });
      });
    } catch (error) {
      if (!isDuplicate(error) || !submissionKey) throw error;
      // The same form arrived twice (double click, retry after a lost reply): it's already saved —
      // unless it was changed in between, which must not be dropped silently.
      const slips = { slips: { select: { fileUrl: true } } };
      const [savedSent, savedReceived] = await Promise.all([prisma.moneySent.findUnique({ where: { submissionKey }, include: slips }), prisma.moneyReceived.findUnique({ where: { submissionKey }, include: slips })]);
      const same = (saved: { slips: { fileUrl: string }[] } | null, input: object | undefined, files: Slip[]) =>
        input ? Boolean(saved) && !diffFields(saved as unknown as Record<string, unknown>, input as Record<string, unknown>).length && files.every((file) => saved!.slips.some((slip) => slip.fileUrl === file.fileUrl)) : !saved;
      if (!same(savedSent, sent?.data, sentSlips.slips) || !same(savedReceived, received?.data, receivedSlips.slips)) {
        return { ok: false as const, error: "This was already saved with the earlier details. Reload the page and use Edit on it in the list." };
      }
    }
    refresh();
    return { ok: true as const };
  });
}

export type GroupPick = { id: string; name: string; from: string; to: string; note: string | null };
const groupPick = (row: { id: string; name: string; fromDate: Date; toDate: Date; note: string | null }): GroupPick => ({ id: row.id, name: row.name, from: dayOf(row.fromDate), to: dayOf(row.toDate), note: row.note });

export async function createMoneyGroup(formData: FormData): Promise<{ ok: true; group: GroupPick } | { ok: false; error: string }> {
  const user = await currentUser();
  if (!user) return SIGNED_OUT;
  const parsed = parseGroupInput((name) => formData.get(name));
  if (!parsed.ok) return parsed;
  return guarded("createMoneyGroup", formData, async () => {
    const submissionKey = submissionKeyOf(formData);
    const group = await prisma.moneyGroup.create({ data: { ...parsed.data, fromDate: new Date(parsed.data.fromDate), toDate: new Date(parsed.data.toDate), submissionKey, createdById: user.id } }).catch((error) => {
      if (!isDuplicate(error) || !submissionKey) throw error;
      return prisma.moneyGroup.findUniqueOrThrow({ where: { submissionKey } }); // the same form twice: already saved
    });
    // No refresh(): it rebuilds the page, and that would empty the record form this can be opened from.
    return { ok: true as const, group: groupPick(group) };
  });
}

/** Groups for the popup that chooses one, latest first. With `days`, only those whose period covers them all. */
export async function listMoneyGroups(search: string, days: string[]): Promise<{ ok: true; groups: GroupPick[]; more: boolean } | { ok: false; error: string }> {
  if (!(await currentUser())) return SIGNED_OUT;
  return guarded("listMoneyGroups", null, async () => {
    const contains = { contains: String(search ?? "").trim().slice(0, 100), mode: "insensitive" as const };
    const sorted = (Array.isArray(days) ? days : []).filter(isDay).sort();
    const rows = await prisma.moneyGroup.findMany({
      where: {
        deletedAt: null,
        ...(contains.contains ? { OR: [{ name: contains }, { note: contains }] } : {}),
        ...(sorted.length ? { fromDate: { lte: new Date(sorted[0]) }, toDate: { gte: new Date(sorted[sorted.length - 1]) } } : {}),
      },
      orderBy: [{ fromDate: "desc" }, { createdAt: "desc" }, { id: "asc" }],
      take: PICK_LIMIT + 1,
    });
    return { ok: true as const, groups: rows.slice(0, PICK_LIMIT).map(groupPick), more: rows.length > PICK_LIMIT };
  });
}

/** Members of a group whose date would fall outside these days. */
const outside = (groupId: string, column: "sentDate" | "receivedDate", from: string, to: string) => {
  const { gte, lt } = dayRange(from, to);
  return { groupId, OR: [{ [column]: { lt: gte } }, { [column]: { gte: lt } }] };
};

// Every edit needs the password and is saved together with its before → after. The `updatedAt`
// condition makes sure "before" is really what got replaced, also when two people save at once.
export async function updateMoneyRecord(formData: FormData): Promise<Result> {
  const user = await currentUser();
  if (!user) return SIGNED_OUT;
  const kind = kindOf(formData);
  const id = String(formData.get("id") || "");
  const read = (name: string) => formData.get(name);
  const sent = kind === "sent" ? parseSentInput(read, sriLankaToday()) : null;
  const received = kind === "received" ? parseReceivedInput(read, sriLankaToday()) : null;
  const group = kind === "group" ? parseGroupInput(read) : null;
  const parsed = (sent ?? received ?? group)!;
  if (!parsed.ok) return parsed;
  return guarded("updateMoneyRecord", formData, async () => {
    const guard = await requireReauthWhen(formData, true);
    if (!guard.ok) return guard;
    await prisma.$transaction(async (tx) => {
      let before: Record<string, unknown> | null;
      let saved = { count: 0 };
      if (group?.ok) {
        const row = await tx.moneyGroup.findFirst({ where: { id, deletedAt: null } });
        before = row;
        if (row) {
          const { fromDate, toDate } = group.data;
          const sentOut = outside(id, "sentDate", fromDate, toDate);
          const receivedOut = outside(id, "receivedDate", fromDate, toDate);
          const count = (await tx.moneySent.count({ where: { ...sentOut, deletedAt: null } })) + (await tx.moneyReceived.count({ where: { ...receivedOut, deletedAt: null } }));
          if (count) throw new Refused(`${count} record${count === 1 ? " in this group is" : "s in this group are"} dated outside that period. Remove ${count === 1 ? "it" : "them"} from the group first, or choose a longer period.`);
          // Ones in the Recycle Bin just leave the group.
          await tx.moneySent.updateMany({ where: sentOut, data: { groupId: null } });
          await tx.moneyReceived.updateMany({ where: receivedOut, data: { groupId: null } });
          saved = await tx.moneyGroup.updateMany({ where: { id, deletedAt: null, updatedAt: row.updatedAt }, data: { ...group.data, fromDate: new Date(fromDate), toDate: new Date(toDate) } });
        }
      } else {
        const where = { where: { id, deletedAt: null }, include: { group: true } };
        const row = sent ? await tx.moneySent.findFirst(where) : await tx.moneyReceived.findFirst(where);
        before = row;
        if (row) {
          const day = sent?.ok ? sent.data.sentDate : received?.ok ? received.data.receivedDate : "";
          const inPeriod = !row.group || (day >= dayOf(row.group.fromDate) && day <= dayOf(row.group.toDate));
          if (!inPeriod && !row.group!.deletedAt) throw new Refused(`This record is in the group "${row.group!.name}" (${dayOf(row.group!.fromDate)} to ${dayOf(row.group!.toDate)}). Remove it from the group first, or keep the date inside that period.`);
          const match = { id, deletedAt: null, updatedAt: row.updatedAt };
          const groupId = inPeriod ? row.groupId : null;
          if (sent?.ok) saved = await tx.moneySent.updateMany({ where: match, data: { ...sent.data, sentDate: new Date(sent.data.sentDate), groupId } });
          if (received?.ok) saved = await tx.moneyReceived.updateMany({ where: match, data: { ...received.data, receivedDate: new Date(received.data.receivedDate), groupId } });
        }
      }
      if (!before) throw new Refused(GONE.error);
      if (!saved.count) throw new Refused(CHANGED);
      const changes = diffFields(before, parsed.data);
      if (changes.length) await auditChange("SensitiveEdit", ENTITY[kind], id, user.id, { record: await labelOf(tx, kind, id), changes }, tx);
    });
    refresh();
    return { ok: true as const };
  });
}

async function labelOf(tx: Tx, kind: Kind, id: string): Promise<string> {
  if (kind === "sent") return sentLabel(await tx.moneySent.findUniqueOrThrow({ where: { id } }));
  if (kind === "received") return receivedLabel(await tx.moneyReceived.findUniqueOrThrow({ where: { id } }));
  return (await tx.moneyGroup.findUniqueOrThrow({ where: { id } })).name;
}

/**
 * To the Recycle Bin, which removes it for good after 30 days; nothing in the app does so earlier.
 * Links, slips and group membership stay stored, so a restore brings them back.
 */
export async function deleteMoneyRecord(formData: FormData): Promise<Result> {
  const user = await currentUser();
  if (!user) return SIGNED_OUT;
  return guarded("deleteMoneyRecord", formData, async () => {
    const guard = await requireReauthWhen(formData, true);
    if (!guard.ok) return guard;
    const kind = kindOf(formData);
    const id = String(formData.get("id") || "");
    await prisma.$transaction(async (tx) => {
      const args = { where: { id, deletedAt: null }, data: { deletedAt: new Date() } };
      const { count } = kind === "sent" ? await tx.moneySent.updateMany(args) : kind === "received" ? await tx.moneyReceived.updateMany(args) : await tx.moneyGroup.updateMany(args);
      if (!count) throw new Refused(GONE.error);
      const row = kind === "sent" ? await tx.moneySent.findUnique({ where: { id } }) : kind === "received" ? await tx.moneyReceived.findUnique({ where: { id } }) : await tx.moneyGroup.findUnique({ where: { id } });
      const deleted = Object.fromEntries(diffFields({}, row as unknown as Record<string, unknown>).filter(({ field }) => !INTERNAL.includes(field)).map(({ field, after }) => [field, after]));
      await auditChange("SensitiveDelete", ENTITY[kind], id, user.id, { record: await labelOf(tx, kind, id), ...deleted }, tx);
    });
    refresh();
    return { ok: true as const };
  });
}

// ---- Slips ------------------------------------------------------------------------------------

export async function addMoneySlips(formData: FormData): Promise<Result> {
  if (!(await currentUser())) return SIGNED_OUT;
  return guarded("addMoneySlips", formData, async () => {
    const kind = kindOf(formData);
    const id = String(formData.get("id") || "");
    const args = { where: { id, deletedAt: null }, include: { slips: { where: { deletedAt: null }, select: { fileUrl: true } } } };
    const record = kind === "received" ? await prisma.moneyReceived.findFirst(args) : await prisma.moneySent.findFirst(args);
    if (!record) return GONE;
    const result = await readSlips(formData);
    if (!result.ok) return result;
    const existing = new Set(record.slips.map((slip) => slip.fileUrl));
    const added = result.slips.filter((slip) => !existing.has(slip.fileUrl));
    if (existing.size + added.length > MAX_SLIPS) return { ok: false as const, error: `A record can have at most ${MAX_SLIPS} slips.` };
    await prisma.moneySlip.createMany({ data: added.map((slip) => ({ ...slip, ...(kind === "received" ? { receivedId: id } : { sentId: id }) })) });
    refresh();
    return { ok: true as const };
  });
}

/** Slips are proof of payment: removing one needs the password and goes to the Recycle Bin. */
export async function removeMoneySlip(formData: FormData): Promise<Result> {
  const user = await currentUser();
  if (!user) return SIGNED_OUT;
  return guarded("removeMoneySlip", formData, async () => {
    const guard = await requireReauthWhen(formData, true);
    if (!guard.ok) return guard;
    const id = String(formData.get("slipId") || "");
    await prisma.$transaction(async (tx) => {
      const { count } = await tx.moneySlip.updateMany({ where: { id, deletedAt: null }, data: { deletedAt: new Date() } });
      if (!count) throw new Refused("That slip was already removed.");
      const slip = await tx.moneySlip.findUniqueOrThrow({ where: { id }, include: { sent: true, received: true } });
      await auditChange("SensitiveDelete", "MoneySlip", id, user.id, { record: slip.fileName, attachedTo: slip.sent ? sentLabel(slip.sent) : slip.received ? receivedLabel(slip.received) : "" }, tx);
    });
    refresh();
    return { ok: true as const };
  });
}

// ---- Linking and grouping -----------------------------------------------------------------------

export type MoneyPick = { id: string; label: string; detail: string };
/**
 * What is picked for what: "received" for a sent, "sent" for a received, and either for a group.
 */
export type PickTarget = { owner: Kind; id: string; pick: "sent" | "received" };

const PICK_LIMIT = 50;
const isTarget = (target: PickTarget) => ["sent", "received", "group"].includes(target.owner) && ["sent", "received"].includes(target.pick) && target.owner !== target.pick;

/** Records already picked, and for a group only those that are free and dated inside its period. */
async function pickFilters(tx: Tx, target: PickTarget) {
  if (target.owner === "group") {
    const group = await tx.moneyGroup.findFirst({ where: { id: target.id, deletedAt: null } });
    if (!group) throw new Refused(GONE.error);
    const range = dayRange(dayOf(group.fromDate), dayOf(group.toDate));
    const free = { deletedAt: null, OR: [{ groupId: null }, { group: { deletedAt: { not: null } } }] };
    const picked = { deletedAt: null, groupId: target.id };
    return { sent: { picked, free: { ...free, sentDate: range } }, received: { picked, free: { ...free, receivedDate: range } } };
  }
  const owner = target.owner === "sent" ? await tx.moneySent.findFirst({ where: { id: target.id, deletedAt: null } }) : await tx.moneyReceived.findFirst({ where: { id: target.id, deletedAt: null } });
  if (!owner) throw new Refused(GONE.error);
  return {
    sent: { picked: { deletedAt: null, links: { some: { receivedId: target.id } } }, free: { deletedAt: null, links: { none: { receivedId: target.id } } } },
    received: { picked: { deletedAt: null, links: { some: { sentId: target.id } } }, free: { deletedAt: null, links: { none: { sentId: target.id } } } },
  };
}

const sentPick = (row: { id: string; lkrAmount: unknown; sentDate: Date; recipientName: string | null; reference: string | null }): MoneyPick => ({ id: row.id, label: sentLabel(row), detail: [row.recipientName, row.reference].filter(Boolean).join(" · ") });
const receivedPick = (row: { id: string; foreignAmount: unknown; currency: string; receivedDate: Date; payerName: string | null; reference: string | null }): MoneyPick => ({ id: row.id, label: receivedLabel(row), detail: [row.payerName, row.reference].filter(Boolean).join(" · ") });

async function pickedNow(tx: Tx, target: PickTarget): Promise<MoneyPick[]> {
  const filters = await pickFilters(tx, target);
  return target.pick === "sent"
    ? (await tx.moneySent.findMany({ where: filters.sent.picked, orderBy: { sentDate: "desc" } })).map(sentPick)
    : (await tx.moneyReceived.findMany({ where: filters.received.picked, orderBy: { receivedDate: "desc" } })).map(receivedPick);
}

/** What the link/group popup shows: everything picked, and the latest records that could be added. */
export async function listMoneyPicks(target: PickTarget, search: string): Promise<{ ok: true; picked: MoneyPick[]; options: MoneyPick[]; more: boolean } | { ok: false; error: string }> {
  if (!(await currentUser())) return SIGNED_OUT;
  if (!isTarget(target)) return GONE;
  return guarded("listMoneyPicks", null, async () => {
    const filters = await pickFilters(prisma, target);
    const term = String(search ?? "").trim().slice(0, 100);
    const contains = { contains: term, mode: "insensitive" as const };
    const amount = Number(term.replace(/,/g, ""));
    const byAmount = term && amount > 0 && Number.isFinite(amount) ? amount : null;
    const options =
      target.pick === "sent"
        ? (await prisma.moneySent.findMany({ where: { AND: [filters.sent.free, term ? { OR: [{ recipientName: contains }, { recipientAccount: contains }, { reference: contains }, { note: contains }, ...(byAmount ? [{ lkrAmount: byAmount }] : [])] } : {}] }, orderBy: [{ sentDate: "desc" }, { createdAt: "desc" }], take: PICK_LIMIT + 1 })).map(sentPick)
        : (await prisma.moneyReceived.findMany({ where: { AND: [filters.received.free, term ? { OR: [{ payerName: contains }, { payerAccount: contains }, { reference: contains }, { note: contains }, { currency: contains }, ...(byAmount ? [{ foreignAmount: byAmount }] : [])] } : {}] }, orderBy: [{ receivedDate: "desc" }, { createdAt: "desc" }], take: PICK_LIMIT + 1 })).map(receivedPick);
    return { ok: true as const, picked: await pickedNow(prisma, target), options: options.slice(0, PICK_LIMIT), more: options.length > PICK_LIMIT };
  });
}

/**
 * Adds and removes links or group members. Sent as additions and removals (not the whole list), so
 * two people working on the same record don't undo each other. Removing needs the password.
 */
export async function saveMoneyPicks(formData: FormData): Promise<Result> {
  const user = await currentUser();
  if (!user) return SIGNED_OUT;
  const target = { owner: String(formData.get("owner")), id: String(formData.get("id") || ""), pick: String(formData.get("pick")) } as PickTarget;
  if (!isTarget(target)) return GONE;
  const add = Array.from(new Set(formData.getAll("add").map(String)));
  const remove = Array.from(new Set(formData.getAll("remove").map(String)));
  return guarded("saveMoneyPicks", formData, async () => {
    const guard = await requireReauthWhen(formData, remove.length > 0);
    if (!guard.ok) return guard;
    await prisma.$transaction(async (tx) => {
      const before = await pickedNow(tx, target);
      const known = new Set(before.map((row) => row.id));
      const added = add.filter((id) => !known.has(id));
      const filters = await pickFilters(tx, target);
      const ids = { id: { in: added } };
      const usable = target.pick === "sent" ? await tx.moneySent.count({ where: { AND: [filters.sent.free, ids] } }) : await tx.moneyReceived.count({ where: { AND: [filters.received.free, ids] } });
      if (usable !== added.length) throw new Refused("One of the chosen records was deleted, moved to another group or changed. Close this and open it again.");
      if (target.owner === "group") {
        const join = { where: ids, data: { groupId: target.id } };
        const leave = { where: { id: { in: remove }, groupId: target.id }, data: { groupId: null } };
        if (target.pick === "sent") {
          await tx.moneySent.updateMany(join);
          await tx.moneySent.updateMany(leave);
        } else {
          await tx.moneyReceived.updateMany(join);
          await tx.moneyReceived.updateMany(leave);
        }
      } else {
        const own = target.owner === "sent" ? { sentId: target.id } : { receivedId: target.id };
        await tx.moneyLink.createMany({ data: added.map((id) => (target.owner === "sent" ? { sentId: target.id, receivedId: id } : { sentId: id, receivedId: target.id })), skipDuplicates: true });
        await tx.moneyLink.deleteMany({ where: { ...own, ...(target.owner === "sent" ? { receivedId: { in: remove } } : { sentId: { in: remove } }) } });
      }
      const after = await pickedNow(tx, target);
      const list = (rows: MoneyPick[]) => rows.map((row) => row.label).join(", ");
      if (list(before) === list(after) && before.length === after.length && after.every((row) => known.has(row.id))) return;
      const field = target.pick === "sent" ? "moneySent" : "moneyReceived";
      await auditChange("SensitiveEdit", ENTITY[target.owner], target.id, user.id, { record: await labelOf(tx, target.owner, target.id), changes: [{ field: target.owner === "group" ? `${field}InGroup` : `linked${field[0].toUpperCase()}${field.slice(1)}`, before: list(before), after: list(after) }] }, tx);
    });
    refresh();
    return { ok: true as const };
  });
}
