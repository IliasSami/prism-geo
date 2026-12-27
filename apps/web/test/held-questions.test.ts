import { test } from "node:test";
import assert from "node:assert/strict";
import { auditOutcome, plainDetail } from "../src/components/engine-copy";

const recorded =
  "Not run: [SerpApi] Today's share of the monthly limit is used (7 of 7; 90 of 250 sent this month). The rest is asked on the next days. · Today's limit for paid answers is used ($0.496 of $0.50). The rest is asked tomorrow or through the free browser.";

test("held-back questions give the recorded reason with its numbers, not a list of possible causes", () => {
  const o = auditOutcome(0, 3, [{ engine: "google_aio", kind: "api_budget_reached", count: 3, detail: recorded }]);
  assert.equal(o.tone, "warning");
  assert.match(o.reason!.next, /7 of 7; 90 of 250/);
  assert.match(o.reason!.next, /\$0\.496 of \$0\.50/);
  assert.doesNotMatch(`${o.reason!.title} ${o.reason!.next}`, /balance|\[SerpApi\]|Not run/);
});

test("an empty balance is named only when it is the recorded reason", () => {
  assert.match(plainDetail("Not run: The DataForSEO balance is empty: top it up at app.dataforseo.com"), /^The DataForSEO balance is empty/);
  assert.equal(plainDetail(undefined), "");
});
