import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BlindWitnessRelay,
  createLightningL402Rail,
  createLocalPaymentRails,
} from "../../relay/index.ts";

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  return Buffer.concat(chunks).toString("utf8");
}

function startMockPhoenixd(password: string) {
  const invoices = new Map<
    string,
    { amountSat: number; preimage: string; bolt11: string; isPaid: boolean }
  >();
  const expectedAuth = `Basic ${Buffer.from(`:${password}`, "utf8").toString("base64")}`;

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (req.headers.authorization !== expectedAuth) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/getinfo") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ nodeId: "02abcdef", chain: "mainnet", version: "0.4.2" }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/createinvoice") {
      const form = new URLSearchParams(await readBody(req));
      const amountSat = Number(form.get("amountSat") ?? "0");
      const preimage = randomBytes(32).toString("hex");
      const paymentHash = createHash("sha256").update(Buffer.from(preimage, "hex")).digest("hex");
      const bolt11 = `lnbc${amountSat}n1phoenixd${paymentHash.slice(0, 24)}`;
      invoices.set(paymentHash, { amountSat, preimage, bolt11, isPaid: false });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ amountSat, paymentHash, serialized: bolt11 }));
      return;
    }
    const m = url.pathname.match(/^\/payments\/incoming\/([0-9a-f]{64})$/);
    if (req.method === "GET" && m) {
      const rec = invoices.get(m[1]!);
      if (!rec) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not found" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          isPaid: rec.isPaid,
          receivedSat: rec.isPaid ? rec.amountSat : 0,
          preimage: rec.isPaid ? rec.preimage : undefined,
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  return {
    server,
    pay(paymentHash: string): string {
      const rec = invoices.get(paymentHash);
      if (!rec) throw new Error(`Unknown invoice ${paymentHash}`);
      rec.isPaid = true;
      return rec.preimage;
    },
  };
}

function startMockLnbits(invoiceKey: string) {
  const invoices = new Map<
    string,
    { amount: number; preimage: string; bolt11: string; paid: boolean }
  >();

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (req.headers["x-api-key"] !== invoiceKey) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ detail: "invalid key" }));
      return;
    }
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/v1/wallet") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "w1", name: "bwr-mainnet", balance: 0 }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/v1/payments") {
      const body = JSON.parse(await readBody(req)) as { out: boolean; amount: number; memo: string };
      expect(body.out).toBe(false);
      const preimage = randomBytes(32).toString("hex");
      const paymentHash = createHash("sha256").update(Buffer.from(preimage, "hex")).digest("hex");
      const bolt11 = `lnbc${body.amount}n1lnbits${paymentHash.slice(0, 24)}`;
      invoices.set(paymentHash, { amount: body.amount, preimage, bolt11, paid: false });
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify({ payment_hash: paymentHash, bolt11 }));
      return;
    }
    const m = url.pathname.match(/^\/api\/v1\/payments\/([0-9a-f]{64})$/);
    if (req.method === "GET" && m) {
      const rec = invoices.get(m[1]!);
      if (!rec) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ detail: "not found" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          paid: rec.paid,
          preimage: rec.paid ? rec.preimage : null,
          details: { amount: rec.paid ? rec.amount * 1000 : 0 },
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  return {
    server,
    pay(paymentHash: string): string {
      const rec = invoices.get(paymentHash);
      if (!rec) throw new Error(`Unknown invoice ${paymentHash}`);
      rec.paid = true;
      return rec.preimage;
    },
  };
}

describe("Lightning L402 Backends (phoenixd + LNbits) & /relay/claim Bearer Pass Flow", () => {
  it("end-to-end phoenixd L402: challenge -> 202 pending -> pay -> 200 Bearer bwr1 pass + native L402 preimage", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "aesa-l402-phoenixd-"));
    const phoenix = startMockPhoenixd("super-secret-phoenix-pass");
    await new Promise<void>((r) => phoenix.server.listen(0, "127.0.0.1", r));
    const phoenixPort = (phoenix.server.address() as AddressInfo).port;

    const rootSecret = randomBytes(32);
    const { rail: l402Rail, client } = createLightningL402Rail({
      backend: "phoenixd",
      rootSecret,
      phoenixd: { url: `http://127.0.0.1:${phoenixPort}`, password: "super-secret-phoenix-pass" },
    });
    const mockXmr = createLocalPaymentRails(rootSecret).xmr402;
    const relay = new BlindWitnessRelay({
      rootDir: join(tmp, "relay"),
      rootSecret,
      rails: [mockXmr, l402Rail],
    });
    const relayServer = relay.createServer();
    await new Promise<void>((r) => relayServer.listen(0, "127.0.0.1", r));
    const relayUrl = `http://127.0.0.1:${(relayServer.address() as AddressInfo).port}`;

    try {
      const info = await client.getInfo();
      expect(info.backend).toBe("phoenixd");
      expect(info.label).toContain("phoenixd(mainnet v0.4.2)");

      // HTML landing page shows BOTH rails
      const htmlRes = await fetch(`${relayUrl}/`, { headers: { accept: "text/html" } });
      expect(htmlRes.status).toBe(200);
      const html = await htmlRes.text();
      expect(html).toContain("XMR402");
      expect(html).toContain("L402");
      expect(html).toContain('value="l402"');

      // 1. Create L402 challenge
      const chalRes = await fetch(`${relayUrl}/relay/challenge`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ vaultId: "ln_vault_01", rail: "l402", tierId: "pass-10mb" }),
      });
      expect(chalRes.status).toBe(200);
      const chal = (await chalRes.json()) as {
        rail: string;
        macaroon: string;
        invoice: string;
        paymentHash: string;
      };
      expect(chal.rail).toBe("l402");
      expect(chal.invoice).toMatch(/^lnbc2000n1phoenixd/);

      // 2. Claim before payment -> HTTP 202 pending
      const pendingRes = await fetch(`${relayUrl}/relay/claim`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: chal.macaroon }),
      });
      expect(pendingRes.status).toBe(202);
      const pending = (await pendingRes.json()) as { paid: boolean; rail: string; requiredSats: number };
      expect(pending.paid).toBe(false);
      expect(pending.rail).toBe("l402");
      expect(pending.requiredSats).toBe(2000);

      // 3. Pay invoice on phoenixd -> claim returns HTTP 200 with Bearer bwr1 pass + preimage
      const preimage = phoenix.pay(chal.paymentHash);
      const paidRes = await fetch(`${relayUrl}/relay/claim`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: chal.macaroon }),
      });
      expect(paidRes.status).toBe(200);
      const paid = (await paidRes.json()) as {
        paid: boolean;
        rail: string;
        authorization: string;
        preimage: string;
        paymentHash: string;
      };
      expect(paid.paid).toBe(true);
      expect(paid.rail).toBe("l402");
      expect(paid.authorization).toMatch(/^Bearer bwr1\./);
      expect(paid.preimage).toBe(preimage);

      // 4. Both Bearer bwr1 pass AND native `Authorization: L402 <macaroon>:<preimage>` work!
      const q1 = await fetch(`${relayUrl}/v/ln_vault_01/quota`, {
        headers: { authorization: paid.authorization },
      });
      expect(q1.status).toBe(200);

      const q2 = await fetch(`${relayUrl}/v/ln_vault_01/quota`, {
        headers: { authorization: `L402 ${chal.macaroon}:${preimage}` },
      });
      expect(q2.status).toBe(200);
    } finally {
      await new Promise<void>((r) => relayServer.close(() => r()));
      await new Promise<void>((r) => phoenix.server.close(() => r()));
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("end-to-end LNbits L402: challenge -> 202 pending -> pay -> 200 Bearer bwr1 pass", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "aesa-l402-lnbits-"));
    const lnbits = startMockLnbits("invoice-read-key-only-xyz");
    await new Promise<void>((r) => lnbits.server.listen(0, "127.0.0.1", r));
    const lnbitsPort = (lnbits.server.address() as AddressInfo).port;

    const rootSecret = randomBytes(32);
    const { rail: l402Rail, client } = createLightningL402Rail({
      backend: "lnbits",
      rootSecret,
      lnbits: { url: `http://127.0.0.1:${lnbitsPort}`, invoiceKey: "invoice-read-key-only-xyz" },
    });
    const relay = new BlindWitnessRelay({
      rootDir: join(tmp, "relay"),
      rootSecret,
      rails: [l402Rail],
    });
    const relayServer = relay.createServer();
    await new Promise<void>((r) => relayServer.listen(0, "127.0.0.1", r));
    const relayUrl = `http://127.0.0.1:${(relayServer.address() as AddressInfo).port}`;

    try {
      const info = await client.getInfo();
      expect(info.backend).toBe("lnbits");
      expect(info.walletName).toBe("bwr-mainnet");

      const chalRes = await fetch(`${relayUrl}/relay/challenge`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ vaultId: "lnbits_vault_01", rail: "l402", tierId: "pass-100mb" }),
      });
      expect(chalRes.status).toBe(200);
      const chal = (await chalRes.json()) as {
        macaroon: string;
        invoice: string;
        paymentHash: string;
      };
      expect(chal.invoice).toMatch(/^lnbc10000n1lnbits/);

      const pendingRes = await fetch(`${relayUrl}/relay/claim`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: chal.macaroon }),
      });
      expect(pendingRes.status).toBe(202);

      lnbits.pay(chal.paymentHash);

      const paidRes = await fetch(`${relayUrl}/relay/claim`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: chal.macaroon }),
      });
      expect(paidRes.status).toBe(200);
      const paid = (await paidRes.json()) as { paid: boolean; authorization: string; receivedSats: number };
      expect(paid.paid).toBe(true);
      expect(paid.receivedSats).toBe(10000);
      expect(paid.authorization).toMatch(/^Bearer bwr1\./);

      const quotaRes = await fetch(`${relayUrl}/v/lnbits_vault_01/quota`, {
        headers: { authorization: paid.authorization },
      });
      expect(quotaRes.status).toBe(200);
    } finally {
      await new Promise<void>((r) => relayServer.close(() => r()));
      await new Promise<void>((r) => lnbits.server.close(() => r()));
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
