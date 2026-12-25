"use client";

import { useState } from "react";
import type { AskResponse } from "@/app/api/ask/route";
import { USERS } from "@/lib/users";
import { formatDate } from "@/lib/utils";

const EXAMPLES = ["Where do we eat the most?", "What did I spend this year?", "Who paid for gas last?"];
const ME_KEY = "bbb-me";

/** Ask about the ledger in plain English. Answers only; it can't change anything. */
export default function AskLedger() {
  const [question, setQuestion] = useState("");
  const [me, setMe] = useState(0);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<AskResponse | null>(null);

  const openUp = () => {
    if (open) return;
    setOpen(true);
    try {
      setMe(Number(localStorage.getItem(ME_KEY)) || 0);
    } catch {
      // Storage blocked: they can still pick a name each time
    }
  };

  const chooseMe = (id: number) => {
    setMe(id);
    try {
      localStorage.setItem(ME_KEY, String(id));
    } catch {
      // Not remembered, that's all
    }
  };

  const ask = async (text: string) => {
    const q = text.trim();
    if (!q || busy) return;
    setQuestion(q);
    setBusy(true);
    setError("");
    setResult(null);
    try {
      const res = await fetch("/api/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: q, userId: me || undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Something went wrong");
      setResult(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-card rounded-xl p-3 mb-3 flex flex-col gap-3">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          ask(question);
        }}
        className="flex gap-2"
      >
        <input
          type="text"
          value={question}
          maxLength={300}
          onFocus={openUp}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Ask the ledger anything"
          aria-label="Ask the ledger"
          className="flex-1 min-w-0 bg-background border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-accent"
        />
        <button
          type="submit"
          disabled={busy || !question.trim()}
          className="px-4 py-2 text-sm font-medium bg-accent text-white rounded-lg hover:bg-accent/90 transition-colors disabled:opacity-40"
        >
          Ask
        </button>
      </form>

      {open && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            value={me}
            onChange={(e) => chooseMe(Number(e.target.value))}
            aria-label="Who are you"
            className="bg-background border border-border rounded-full px-2.5 py-1 text-muted focus:outline-none focus:border-accent"
          >
            <option value={0}>I am...</option>
            {USERS.map((u) => (
              <option key={u.id} value={u.id}>I am {u.name}</option>
            ))}
          </select>
          {!result &&
            !busy &&
            EXAMPLES.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => ask(q)}
                className="px-2.5 py-1 rounded-full bg-accent/10 text-accent hover:bg-accent/20 transition-colors"
              >
                {q}
              </button>
            ))}
        </div>
      )}

      <div aria-live="polite" className={busy || error || result ? "" : "sr-only"}>
        {busy && <p className="text-sm text-muted animate-pulse px-1">Checking the books...</p>}
        {error && <p className="text-sm text-negative bg-negative/10 rounded-lg px-3 py-2">{error}</p>}
        {result && (
          <div className="bg-background rounded-lg px-3 py-3 space-y-2">
            <p className="text-sm whitespace-pre-line">{result.answer}</p>
            {result.sources.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {result.sources.map((s) => (
                  // A plain link: the list below only reads its filters on a full load
                  <a
                    key={s.id}
                    href={s.href}
                    className="max-w-full flex px-2 py-0.5 text-[11px] rounded-full bg-card text-muted hover:text-foreground transition-colors"
                  >
                    <span className="truncate">{s.item}</span>
                    <span className="shrink-0 whitespace-pre"> · {formatDate(s.date)}</span>
                  </a>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
