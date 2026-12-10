// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// The canary's certificate check (build-tools/certificate.ts): when a TLS
// handshake passes and when it fails. The live handshake is exercised by the
// daily canary, not here, so the suite stays offline.

import { test } from "node:test";
import assert from "node:assert/strict";
import { assess, checkCertificate, MIN_DAYS, type Handshake } from "../build-tools/certificate.ts";

const now = new Date("2026-12-10T00:00:00Z");
const ok: Handshake = {
  protocol: "TLSv1.3",
  validFrom: "Nov 28 00:00:00 2026 GMT",
  validTo: "Feb 26 23:59:59 2027 GMT",
  subject: "*.github.io",
  issuer: "Let's Encrypt YR2",
};

test("a TLS 1.3 handshake with a certificate valid for 78 more days passes", () => {
  assert.equal(assess(ok, now), 78);
});

test("TLS 1.2 passes", () => {
  assert.equal(assess({ ...ok, protocol: "TLSv1.2" }, now), 78);
});

for (const protocol of ["TLSv1.1", "TLSv1", "SSLv3", null]) {
  test(`${protocol ?? "no protocol"} fails`, () => {
    assert.throws(() => assess({ ...ok, protocol }, now), /not TLS 1\.2 or 1\.3/);
  });
}

test(`a certificate with exactly ${MIN_DAYS} days left passes`, () => {
  const validTo = new Date(now.getTime() + MIN_DAYS * 24 * 60 * 60 * 1000).toUTCString();
  assert.equal(assess({ ...ok, validTo }, now), MIN_DAYS);
});

test(`a certificate with less than ${MIN_DAYS} days left fails`, () => {
  const validTo = new Date(now.getTime() + MIN_DAYS * 24 * 60 * 60 * 1000 - 1000).toUTCString();
  assert.throws(() => assess({ ...ok, validTo }, now), /expires on .* in 20 days/);
});

test("an expired certificate fails", () => {
  assert.throws(() => assess({ ...ok, validTo: "Dec 01 00:00:00 2026 GMT" }, now), /expires on/);
});

test("a certificate that is not yet valid fails", () => {
  assert.throws(() => assess({ ...ok, validFrom: "Dec 20 00:00:00 2026 GMT" }, now), /not valid before/);
});

test("an unreadable validity period fails", () => {
  assert.throws(() => assess({ ...ok, validTo: "" }, now), /no readable validity period/);
});

test("only https:// sites are checked", async () => {
  await assert.rejects(checkCertificate("http://example.github.io/"), /not an https:\/\/ URL/);
});
