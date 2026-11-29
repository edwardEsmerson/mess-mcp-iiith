// Latency metrics: portal time per tool call, latency buckets in the daily totals, and the dashboard's
// percentiles and slowest-calls table. Builds the recorder on an in-memory SQLite store with a pinned clock.

import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { MessApiError } from "../dist/api/client.js";
import { renderDashboard } from "../dist/metrics/dashboard.js";
import { busyMs, MetricsRecorder } from "../dist/metrics/recorder.js";
import { SqliteMetricsStore } from "../dist/metrics/sqlite.js";
import { TimedMessApi } from "../dist/metrics/timed-api.js";

const NOW = Date.parse("2026-10-26T06:30:00Z");
const TODAY = "2026-10-26";

function recorder() {
  return new MetricsRecorder(new SqliteMetricsStore(new DatabaseSync(":memory:")), () => NOW, () => TODAY);
}

function dashboard(rec) {
  rec.flush();
  return renderDashboard({
    days: 7,
    today: TODAY,
    counts: rec.store.counts("2026-10-20"),
    activePerDay: [],
    activeInWindow: 0,
    connected: [],
    portal: rec.portal,
    recentCalls: rec.recentCalls(),
    host: "example.test",
    version: "test",
    startedAt: NOW,
    now: NOW,
    rssBytes: 0,
  });
}

const span = (request, start, ms) => ({ request, start, ms });

test("portal time counts parallel requests once", () => {
  assert.equal(busyMs([]), 0);
  assert.equal(busyMs([span("GET /a", 0, 100), span("GET /b", 50, 100)]), 150, "overlapping");
  assert.equal(busyMs([span("GET /a", 0, 100), span("GET /b", 10, 20)]), 100, "one inside another");
  assert.equal(busyMs([span("GET /b", 200, 50), span("GET /a", 0, 100)]), 150, "in sequence, given out of order");
});

test("TimedMessApi reports method and path, and failures, without parameters", async () => {
  const seen = [];
  const inner = {
    get: async () => ({ data: 1 }),
    post: async () => {
      throw new MessApiError("past the deadline", 400);
    },
  };
  const api = new TimedMessApi(inner, (s, error) => seen.push({ request: s.request, error }));
  assert.deepEqual(await api.get("/registrations/bill", { month: 10 }), { data: 1 });
  await assert.rejects(api.post("/registrations", { meal_date: "2026-10-27" }), /past the deadline/);
  assert.deepEqual(
    seen.map((s) => [s.request, s.error?.status]),
    [
      ["GET /registrations/bill", undefined],
      ["POST /registrations", 400],
    ],
  );
});

test("the dashboard shows percentiles, the portal's share and the slowest calls", () => {
  const rec = recorder();
  // Nine fast reads, then one slow write: a mess list check and three meals in a row
  for (let i = 0; i < 9; i++) {
    const portal = [span("GET /registrations/bill", 0, 300)];
    portal.forEach((s) => rec.portalRequest(s));
    rec.toolCall("get_bill", 400, undefined, "grant-1", portal);
  }
  const writes = [span("GET /mess/info", 0, 2000), ...[0, 1, 2].map((i) => span("POST /registrations", 2000 + i * 8000, 8000))];
  writes.forEach((s) => rec.portalRequest(s));
  rec.toolCall("set_meal_mess", 26_500, undefined, "grant-1", writes);
  rec.mcpRequest("tools/call", 200, 600);
  rec.mcpRequest("tools/list", 401, 5);

  const html = dashboard(rec);
  assert.match(html, /<code>get_bill<\/code><\/td><td class="n">9<\/td><td class="n">0<\/td><td class="n">[^<]+ ms<\/td>/);
  assert.match(html, /<code>set_meal_mess<\/code>[^]*?<td class="n">4\.0 per call<\/td>/, "portal requests per call");
  assert.match(html, /<code>POST \/registrations<\/code><\/td><td class="n">3<\/td><td class="n">0<\/td>[^]*?<td class="n">24\.0 s<\/td>/, "total time per endpoint");
  assert.match(html, /<code>tools\/list<\/code><\/td><td class="n">1<\/td><td class="n">1<\/td><td class="n">–<\/td>/, "a refused request is counted, not timed");
  assert.match(html, /Calls over 10 s<\/span><span class="value">1<\/span>/);

  const slowest = html.slice(html.indexOf("<h2>Slowest tool calls"));
  assert.match(slowest, /<code>set_meal_mess<\/code><\/td><td class="n">26\.5 s<\/td><td class="n">26\.0 s<\/td><td class="n">500 ms<\/td>/, "first row is the slowest, split into portal and the rest");
  assert.match(slowest, /<code>GET \/mess\/info<\/code> 2\.0 s, <code>POST \/registrations<\/code> ×3 \(24\.0 s\)/);
});

test("recent calls are capped and keep no arguments", () => {
  const rec = recorder();
  for (let i = 0; i < 600; i++) rec.toolCall("get_bill", i, undefined, "grant-1", [span("GET /registrations/bill", 0, i)]);
  const recent = rec.recentCalls();
  assert.equal(recent.length, 500);
  assert.equal(recent[0].ms, 100, "the oldest are dropped first");
  assert.deepEqual(Object.keys(recent[0]).sort(), ["at", "ms", "outcome", "portal", "portalMs", "tool"]);
});
