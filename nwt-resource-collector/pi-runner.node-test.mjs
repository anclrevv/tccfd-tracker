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
