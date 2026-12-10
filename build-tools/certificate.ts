// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Certificate check of the site's TLS endpoint:
//
//   * the certificate chain is valid for the host name (Node.js verifies it
//     against its bundled root certificates);
//   * the connection negotiates TLS 1.2 or 1.3;
//   * the certificate stays valid for at least MIN_DAYS more days.
//
// GitHub issues and renews the Pages certificates (90-day Let's Encrypt
// certificates, renewed about 30 days before they expire), so this only fails
// if renewal stops. It needs only a TLS handshake, not an HTTP request, so it
// also works while the Pages site requires sign-in. Run daily by
// .github/workflows/canary.yml. Needs only Node.js: no dependencies.
//
//   node build-tools/certificate.ts https://example.github.io/dogwood-playground/

import { connect } from "node:tls";

export const MIN_DAYS = 21;
const DAY_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 15_000;

export interface Handshake {
  protocol: string | null;
  validFrom: string;
  validTo: string;
  subject: string;
  issuer: string;
}

/** Throws with a description of the first property that fails; otherwise returns the days left. */
export function assess(handshake: Handshake, now: Date = new Date(), minDays: number = MIN_DAYS): number {
  if (handshake.protocol !== "TLSv1.2" && handshake.protocol !== "TLSv1.3") {
    throw new Error(`negotiated ${handshake.protocol ?? "no protocol"}, not TLS 1.2 or 1.3`);
  }
  const from = Date.parse(handshake.validFrom);
  const to = Date.parse(handshake.validTo);
  if (Number.isNaN(from) || Number.isNaN(to)) throw new Error("the certificate has no readable validity period");
  if (now.getTime() < from) throw new Error(`the certificate is not valid before ${handshake.validFrom}`);
  const days = Math.floor((to - now.getTime()) / DAY_MS);
  if (days < minDays) throw new Error(`the certificate expires on ${handshake.validTo}, in ${days} days (minimum ${minDays})`);
  return days;
}

/** The TLS handshake with `host`, with the chain verified for that name. */
export function handshake(host: string, port = 443): Promise<Handshake> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port, servername: host, minVersion: "TLSv1.2", rejectUnauthorized: true }, () => {
      const cert = socket.getPeerCertificate();
      const result: Handshake = {
        protocol: socket.getProtocol(),
        validFrom: cert.valid_from,
        validTo: cert.valid_to,
        subject: String(cert.subject?.CN ?? ""),
        issuer: [cert.issuer?.O, cert.issuer?.CN].filter(Boolean).join(" "),
      };
      socket.end();
      resolve(result);
    });
    socket.setTimeout(TIMEOUT_MS, () => socket.destroy(new Error(`${host}:${port}: no TLS handshake within ${TIMEOUT_MS / 1000}s`)));
    socket.on("error", reject);
  });
}

/** Throws with a description of the first check that fails. */
export async function checkCertificate(site: string, log: (line: string) => void = () => {}): Promise<void> {
  const url = new URL(site);
  if (url.protocol !== "https:") throw new Error(`${site}: not an https:// URL`);
  const result = await handshake(url.hostname, url.port ? Number(url.port) : 443);
  const days = assess(result);
  log(`host: ${url.hostname} (${result.protocol})`);
  log(`certificate: ${result.subject}, issued by ${result.issuer}`);
  log(`valid until: ${result.validTo} (${days} days)`);
}

if (import.meta.main) {
  const site = process.argv[2];
  if (!site) {
    console.error("usage: node build-tools/certificate.ts <site URL>");
    process.exit(2);
  }
  try {
    await checkCertificate(site, console.log);
    console.log("certificate check passed");
  } catch (error) {
    console.error(`certificate check failed: ${(error as Error).message}`);
    process.exit(1);
  }
}
