import assert from "node:assert/strict";
import test from "node:test";
import { submitNwtOfficialSnapshot } from "./pi-runner.bundle.mjs";

const settings = {
  collectorId: "pi5-nwt-resource",
  secret: "7c".repeat(32),
  ingestBaseUrl: "https://staging.example",
};

const official = {
  status: 200,
  data: JSON.stringify({ type: "FeatureCollection", features: [] }),
};

test("accepts only an explicit staging ingest acceptance response", async () => {
  let upload = false;
  await submitNwtOfficialSnapshot(settings, async (input) => {
    const url = String(input);
    if (url.startsWith("https://e.ntpc.gov.tw/")) {
      return new Response(JSON.stringify(official), { headers: { "content-type": "application/json" } });
    }
    upload = url === "https://staging.example/internal/resources/v1/new-taipei";
    return Response.json({ accepted: true });
  });
  assert.equal(upload, true);
});

test("rejects a generic 200 response that does not confirm persistence", async () => {
  await assert.rejects(() => submitNwtOfficialSnapshot(settings, async (input) => {
    if (String(input).startsWith("https://e.ntpc.gov.tw/")) {
      return new Response(JSON.stringify(official), { headers: { "content-type": "application/json" } });
    }
    return Response.json({ ok: true });
  }), /NWT_RESOURCE_INGEST_REJECTED_RESPONSE/);
});

for (const [stage, code, expected] of [
  ["UPSTREAM", "UND_ERR_CONNECT_TIMEOUT", "CONNECT_TIMEOUT"],
  ["UPSTREAM", "CERT_HAS_EXPIRED", "TLS_CERT_EXPIRED"],
  ["INGEST", "UND_ERR_CONNECT_TIMEOUT", "CONNECT_TIMEOUT"],
  ["INGEST", "sensitive unknown value", "NETWORK"],
]) {
  test(`classifies ${stage} ${expected} without logging upstream data or retrying`, async () => {
    let calls = 0;
    await assert.rejects(() => submitNwtOfficialSnapshot(settings, async () => {
      if (++calls === 1 && stage === "INGEST") return Response.json(official);
      throw new TypeError("private URL", { cause: { code } });
    }), { message: `NWT_RESOURCE_${stage}_${expected}` });
    assert.equal(calls, stage === "UPSTREAM" ? 1 : 2);
  });
}
