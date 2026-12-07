import Link from "next/link";
import { LayoutGrid, List } from "lucide-react";

/** List / Grid switch. `wideOnly` is for pages where smaller screens always get cards. */
export function LayoutSwitch({ list, listHref, gridHref, wideOnly = true }: { list: boolean; listHref: string; gridHref: string; wideOnly?: boolean }) {
  const options = [
    { label: "List view", active: list, href: listHref, icon: <List className="size-4" /> },
    { label: "Grid view", active: !list, href: gridHref, icon: <LayoutGrid className="size-4" /> },
  ];
  return (
    <div className={`mb-3 justify-end ${wideOnly ? "hidden xl:flex" : "flex"}`}>
      <div className="inline-flex overflow-hidden rounded-lg border border-slate-300">
        {options.map((option) => (
          <Link key={option.label} scroll={false} href={option.href} aria-label={option.label} title={option.label} aria-current={option.active ? "true" : undefined} className={`px-2.5 py-1.5 ${option.active ? "bg-slate-900 text-white" : "bg-white text-slate-600 hover:bg-slate-50"}`}>
            {option.icon}
          </Link>
        ))}
      </div>
    </div>
  );
}
