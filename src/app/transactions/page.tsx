import { countUncategorised, getTransactionsPage } from "@/lib/transaction-query";
import { filtersFromParams, filtersToQuery } from "@/lib/transaction-filters";
import TransactionList from "@/components/TransactionList";
import AskLedger from "@/components/AskLedger";

export const dynamic = "force-dynamic";

export default async function TransactionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const filters = filtersFromParams({
    get: (name) => {
      const v = params[name];
      return Array.isArray(v) ? v[0] : v;
    },
  });
  // Main ledger only — trips have their own pages
  const { transactions, total } = await getTransactionsPage({ tripId: null, skip: 0, take: 20, filters });
  const uncategorised = await countUncategorised();

  return (
    <div className="max-w-2xl mx-auto px-4 py-6">
      <h1 className="text-lg font-bold mb-4">Transactions</h1>
      <AskLedger />
      <TransactionList
        key={filtersToQuery(filters)}
        initialTransactions={transactions}
        initialTotal={total}
        initialFilters={filters}
        initialUncategorised={uncategorised}
      />
    </div>
  );
}
