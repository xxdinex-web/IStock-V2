import Link from "next/link";
import { ContentLoading } from "@/components/ui/content-loading";
import { FormSaving } from "@/components/ui/saving";
import { RateChart, SentChart } from "@/components/money-sent/charts";
import { TransferForm } from "@/components/money-sent/transfer-form";
import { bucketSent, currencyStats, type TransferRow } from "@/lib/money-transfers";

// Counts how often each action really ran, to prove that double clicks save once.
const counts = ((globalThis as unknown as { uiTestCounts?: { form: number; transfer: number } }).uiTestCounts ??= { form: 0, transfer: 0 });
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function slowForm() {
  "use server";
  counts.form += 1;
  await wait(1200);
}
async function slowTransfer(formData: FormData): Promise<{ ok: true } | { ok: false; error: string }> {
  "use server";
  counts.transfer += 1;
  await wait(1200);
  if (formData.get("sent_note") === "fail") return { ok: false, error: "Refused by the harness." };
  return { ok: true };
}
const harnessGroups = [
  { id: "g1", name: "December yen", from: "2026-12-01", to: "2026-12-31", note: null },
  { id: "g2", name: "Car import", from: "2026-11-01", to: "2026-12-31", note: "Two cars" },
];
async function listGroups(search: string, days: string[]) {
  "use server";
  const fits = (group: (typeof harnessGroups)[number]) => days.every((day) => day >= group.from && day <= group.to);
  return { ok: true as const, groups: harnessGroups.filter((group) => fits(group) && group.name.toLowerCase().includes(search.toLowerCase())), more: false };
}
async function createGroup(formData: FormData) {
  "use server";
  return { ok: true as const, group: { id: "new", name: String(formData.get("name")), from: String(formData.get("fromDate")), to: String(formData.get("toDate")), note: null } };
}
async function startUpload(): Promise<{ ok: false; error: string }> {
  "use server";
  return { ok: false, error: "Uploads are off in the harness." };
}

const rows: TransferRow[] = [
  { day: "2026-12-01", currency: "JPY", foreignAmount: 500000, lkrAmount: 1025000 },
  { day: "2026-12-03", currency: "JPY", foreignAmount: 1200000, lkrAmount: 2496000 },
  { day: "2026-12-03", currency: "USD", foreignAmount: 4000, lkrAmount: 1208000 },
  { day: "2026-12-06", currency: "JPY", foreignAmount: 800000, lkrAmount: 1624000 },
];

/** Loading screens (saving, changing page) and the Money Sent form and charts. */
export default async function UiTestSavingPage({ searchParams }: { searchParams: { slow?: string } }) {
  if (searchParams.slow) await wait(1500);
  return (
    <main className="min-w-0 p-3 sm:p-6">
      <nav className="flex flex-wrap gap-3 text-sm">
        <Link prefetch={false} href="/ui-test/saving?slow=1" data-testid="same-page-link">Filter</Link>
        <Link prefetch={false} href="/ui-test/forms" data-testid="other-page-link">Other page</Link>
      </nav>
      <ContentLoading>
        <div data-testid="harness-ready" className="grid gap-4">
          <p data-testid="form-count">{counts.form}</p>
          <p data-testid="transfer-count">{counts.transfer}</p>
          <form action={slowForm}>
            <FormSaving />
            <button className="btn btn-md btn-primary" data-testid="form-save">Save form</button>
          </form>
          <TransferForm action={slowTransfer} slips={{ start: startUpload, direct: startUpload }} today="2026-12-07" lastRates={{ JPY: 2.05 }} groups={{ list: listGroups, create: createGroup }} />
          <SentChart buckets={bucketSent(rows, "2026-12-01", "2026-12-07").buckets} />
          {currencyStats(rows).filter((stats) => stats.points.length > 1).map((stats) => <RateChart key={stats.currency} stats={stats} />)}
        </div>
      </ContentLoading>
    </main>
  );
}
