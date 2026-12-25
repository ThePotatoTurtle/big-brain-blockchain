import Link from "next/link";
import type { Memory } from "@/lib/memories";
import { getUserById } from "@/lib/users";
import { formatDate } from "@/lib/utils";

/** What everyone was up to around this date in earlier years. Hidden when nothing was. */
export default function Memories({ memories }: { memories: Memory[] }) {
  if (memories.length === 0) return null;
  return (
    <section className="bg-card rounded-xl p-4 md:p-6">
      <h2 className="text-sm font-semibold text-muted uppercase tracking-wider mb-2">This week, back then</h2>
      <ul>
        {memories.map((m) => (
          <li key={m.id}>
            <Link
              href={m.tripSlug ? `/trips/${m.tripSlug}` : `/transactions?id=${m.id}`}
              className="flex items-center gap-3 -mx-2 px-2 py-2 rounded-lg hover:bg-background transition-colors"
            >
              {m.photoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element -- one small photo; no image optimisation needed
                <img src={m.photoUrl} alt="" loading="lazy" className="w-11 h-11 rounded-lg object-cover shrink-0 bg-background" />
              ) : (
                <span className="w-11 h-11 rounded-lg bg-background shrink-0 flex flex-col items-center justify-center leading-none">
                  <span className="text-sm font-semibold">{m.yearsAgo}</span>
                  <span className="text-[10px] text-muted mt-0.5">{m.yearsAgo === 1 ? "yr" : "yrs"} ago</span>
                </span>
              )}
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium truncate">{m.item}</span>
                <span className="block text-xs text-muted line-clamp-2">
                  {m.photoUrl ? `${m.yearsAgo} ${m.yearsAgo === 1 ? "year" : "years"} ago · ` : ""}
                  {formatDate(m.date)}
                  {m.tripName ? ` · ${m.tripName}` : ""} · {m.people.map((id) => getUserById(id)?.name).join(", ")}
                </span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
