import Link from "next/link";

const TABS = [
  { id: "balances", href: "/history", label: "Balances" },
  { id: "stats", href: "/history/stats", label: "Stats" },
] as const;

/** Switch between the two pages under History. */
export default function HistoryTabs({ active }: { active: (typeof TABS)[number]["id"] }) {
  return (
    <nav className="flex bg-card rounded-lg p-1 w-full sm:w-64" aria-label="History sections">
      {TABS.map((t) => (
        <Link
          key={t.id}
          href={t.href}
          aria-current={t.id === active ? "page" : undefined}
          className={`flex-1 py-1.5 text-center text-sm font-medium rounded-md transition-colors ${
            t.id === active ? "bg-accent text-white" : "text-muted hover:text-foreground"
          }`}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
