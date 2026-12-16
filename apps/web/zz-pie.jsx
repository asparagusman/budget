import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "@/styles/app.css";
import { AccountsPie, LinesPie } from "@/components/allocation-pie.jsx";
const rows = [["Income + Bills", 294579], ["2UP", 286630], ["Raiz", 54611], ["ubank (PL Buffer)", 48914], ["ubank (Holiday)", 54611], ["ubank (House)", 54610], ["NewHope", 25205], ["ubank (Generosity)", 4201], ["ubank (Mojo)", 16803]];
const accounts = rows.map(([name], i) => ({ id: `00000000-0000-4000-8000-00000000030${i + 1}`, name }));
const result = { transfers: rows.map(([, perMonthCents], i) => ({ accountId: accounts[i].id, perMonthCents })) };
const names = { 2: "Invest", 3: "PL Buffer", 4: "Save (Holiday)", 5: "Save (House)", 6: "Tithe (Church)", 7: "Tithe (Generosity Fund)", 8: "Bill Shock Save" };
const lines = Object.entries(names).map(([i, label]) => ({ id: `l${i}`, label, accountId: accounts[i].id, perMonthCents: rows[i][1], shownCents: Math.round((rows[i][1] * 12) / 26) }));
createRoot(document.getElementById("root")).render(
  <QueryClientProvider client={new QueryClient()}>
    <div className="mx-auto grid max-w-4xl grid-cols-1 items-start gap-6 p-4 md:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="rounded-(--radius-card) bg-surface p-5"><LinesPie accounts={accounts} lines={lines} noun="fortnight" /></div>
      <div className="rounded-(--radius-card) bg-surface p-5"><AccountsPie accounts={accounts} result={result} /></div>
    </div>
  </QueryClientProvider>,
);
