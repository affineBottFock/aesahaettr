import { createHash, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BlindVaultSyncClient,
  BlindWitnessRelay,
  DEFAULT_RELAY_TIERS,
  MoneroWalletRpcClient,
  createMoneroXmr402Rail,
  formatMoneroUri,
  formatPiconeroAsXmr,
  loadOrCreateRelayRootSecret,
} from "../../relay/index.ts";
import { generateVaultKey } from "../../userland/crypto.ts";

// ---------------------------------------------------------------------------
// Authentic Local `monero-wallet-rpc` Mock Server with RFC 7616 Digest Auth
// ---------------------------------------------------------------------------

type MockRpcTransfer = {
  txid: string;
  amount: string; // uint64 piconero string (emitted as raw JSON integer to test BigInt parsing!)
  confirmations: number;
  inPool: boolean;
  height: number;
  timestamp: number;
  subaddrIndex: number;
};

type MockProofRecord = {
  txid: string;
  address: string;
  message: string;
  signature: string;
  received: string;
  confirmations: number;
  inPool: boolean;
};

function startMockMoneroWalletRpc(opts: {
  readonly username: string;
  readonly password: string;
}): Promise<{
  readonly server: Server;
  readonly url: string;
  readonly transfers: MockRpcTransfer[];
  readonly proofs: MockProofRecord[];
  readonly createdSubaddresses: Array<{ index: number; address: string; label: string }>;
  getDigestChallengeCount(): number;
  close(): Promise<void>;
}> {
  const realm = "monero-rpc";
  const nonce = randomBytes(16).toString("hex");
  const opaque = randomBytes(8).toString("hex");
  const transfers: MockRpcTransfer[] = [];
  const proofs: MockProofRecord[] = [];
  const createdSubaddresses: Array<{ index: number; address: string; label: string }> = [];
  let nextAddrIndex = 1;
  let digestChallengeCount = 0;

  function verifyDigestHeader(authHeader: string, method: string, uri: string): boolean {
    if (!authHeader.startsWith("Digest ")) return false;
    const params: Record<string, string> = {};
    const re = /([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|([^,\s]+))/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(authHeader.slice(7))) !== null) {
      params[m[1]!.toLowerCase()] = m[2] ?? m[3] ?? "";
    }
    if (
      params["username"] !== opts.username ||
      params["realm"] !== realm ||
      params["nonce"] !== nonce ||
      params["uri"] !== uri
    ) {
      return false;
    }
    const ha1 = createHash("md5").update(`${opts.username}:${realm}:${opts.password}`).digest("hex");
    const ha2 = createHash("md5").update(`${method}:${uri}`).digest("hex");
    const expected = createHash("md5")
      .update(`${ha1}:${nonce}:${params["nc"]}:${params["cnonce"]}:auth:${ha2}`)
      .digest("hex");
    return params["response"] === expected;
  }

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const auth = String(req.headers.authorization ?? "");
    const uri = req.url ?? "/json_rpc";
    if (!verifyDigestHeader(auth, req.method ?? "POST", uri)) {
      digestChallengeCount++;
      res.writeHead(401, {
        "www-authenticate": `Digest realm="${realm}", qop="auth", nonce="${nonce}", opaque="${opaque}", algorithm=MD5`,
        "content-type": "text/plain",
      });
      res.end("Unauthorized");
      return;
    }

    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      id: string;
      method: string;
      params?: Record<string, unknown>;
    };

    const sendOk = (rawResultJson: string) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(`{"jsonrpc":"2.0","id":${JSON.stringify(body.id)},"result":${rawResultJson}}`);
    };

    if (body.method === "get_version") {
      sendOk(`{"version":196623,"release":true}`);
      return;
    }
    if (body.method === "get_height") {
      sendOk(`{"height":1750420}`);
      return;
    }
    if (body.method === "create_address") {
      const idx = nextAddrIndex++;
      const label = String(body.params?.["label"] ?? "");
      const addr = `77StagenetSub${String(idx).padStart(4, "0")}${"x".repeat(78)}`;
      createdSubaddresses.push({ index: idx, address: addr, label });
      sendOk(JSON.stringify({ address: addr, address_index: idx }));
      return;
    }
    if (body.method === "check_tx_proof") {
      const p = body.params ?? {};
      const match = proofs.find(
        (x) =>
          x.txid === p["txid"] &&
          x.address === p["address"] &&
          x.message === p["message"] &&
          x.signature === p["signature"],
      );
      if (!match) {
        sendOk(`{"good":false,"received":0,"confirmations":0,"in_pool":false}`);
        return;
      }
      // Emit bare uint64 integer for `received` just like real monero-wallet-rpc!
      sendOk(
        `{"good":true,"received":${match.received},"confirmations":${match.confirmations},"in_pool":${match.inPool}}`,
      );
      return;
    }
    if (body.method === "get_transfers") {
      const p = body.params ?? {};
      const wanted = Array.isArray(p["subaddr_indices"]) ? (p["subaddr_indices"] as number[]) : null;
      const matching = transfers.filter((t) => !wanted || wanted.includes(t.subaddrIndex));
      const inList = matching
        .filter((t) => !t.inPool)
        .map(
          (t) =>
            `{"txid":${JSON.stringify(t.txid)},"amount":${t.amount},"confirmations":${t.confirmations},"height":${t.height},"timestamp":${t.timestamp},"subaddr_index":{"major":0,"minor":${t.subaddrIndex}}}`,
        );
      const poolList = matching
        .filter((t) => t.inPool)
        .map(
          (t) =>
            `{"txid":${JSON.stringify(t.txid)},"amount":${t.amount},"confirmations":0,"height":0,"timestamp":${t.timestamp},"subaddr_index":{"major":0,"minor":${t.subaddrIndex}}}`,
        );
      sendOk(`{"in":[${inList.join(",")}],"pool":[${poolList.join(",")}]}`);
      return;
    }

    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: body.id,
        error: { code: -32601, message: `Method not found: ${body.method}` },
      }),
    );
  });

  return new Promise((resolvePromise) => {
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      resolvePromise({
        server,
        url: `http://127.0.0.1:${port}/json_rpc`,
        transfers,
        proofs,
        createdSubaddresses,
        getDigestChallengeCount: () => digestChallengeCount,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

describe("Live Monero XMR402 Rail (Digest Auth, OutProofV2, /relay/claim Polling, Anti-Replay & Restart Persistence)", () => {
  it("formats exact BigInt piconero amounts and monero: URIs without float rounding", () => {
    expect(formatPiconeroAsXmr("15000000000")).toBe("0.015");
    expect(formatPiconeroAsXmr("1000000000000")).toBe("1");
    expect(formatPiconeroAsXmr("12345678901234567")).toBe("12345.678901234567");
    const uri = formatMoneroUri({
      subaddress: "88TestAddr",
      amountPiconero: "50000000000",
      description: "pass-100mb",
    });
    expect(uri).toBe("monero:88TestAddr?tx_amount=0.05&tx_description=pass-100mb");
  });

  it("completes RFC 7616 Digest Auth, Path B /relay/claim polling, Path A OutProofV2, anti-replay, and survives server restart", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "aesa-monero-xmr402-"));
    const relayDir = join(tmp, "relay");
    const folderA = join(tmp, "vault-A");
    const folderB = join(tmp, "vault-B");
    mkdirSync(folderA, { recursive: true });
    mkdirSync(folderB, { recursive: true });

    const mockRpc = await startMockMoneroWalletRpc({
      username: "viewonly",
      password: "super-secret-rpc-password",
    });

    const bootRelay = () => {
      const rootSecret = loadOrCreateRelayRootSecret(relayDir);
      const live = createMoneroXmr402Rail({
        rootSecret,
        rpc: {
          url: mockRpc.url,
          username: "viewonly",
          password: "super-secret-rpc-password",
        },
        accountIndex: 0,
        minConfirmations: 1,
      });
      const relay = new BlindWitnessRelay({
        rootDir: relayDir,
        rootSecret,
        rails: [live.rail],
        requireEncryptedPayloads: true,
        publicReads: false,
      });
      const server = relay.createServer();
      return { relay, server, rpc: live.rpc };
    };

    let running = bootRelay();
    await new Promise<void>((r) => running.server.listen(0, "127.0.0.1", r));
    let port = (running.server.address() as AddressInfo).port;
    let baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. Verify Digest Auth challenge-response + caching on RPC calls
      const ver = await running.rpc.getVersion();
      expect(ver.version).toBe(196623);
      expect(mockRpc.getDigestChallengeCount()).toBe(1);
      const height = await running.rpc.getHeight();
      expect(height).toBe(1750420);
      // Cached digest nonce avoided a second 401 round-trip!
      expect(mockRpc.getDigestChallengeCount()).toBe(1);

      // 1b. Verify content-negotiated root page: HTML for browsers, pure JSON for API/CLI
      const htmlRes = await fetch(`${baseUrl}/`, { headers: { accept: "text/html,application/xhtml+xml" } });
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get("content-type")).toContain("text/html");
      const htmlText = await htmlRes.text();
      expect(htmlText).toContain("Blind Witness Relay");
      expect(htmlText).toContain("XMR402");

      const jsonRootRes = await fetch(`${baseUrl}/`, { headers: { accept: "application/json" } });
      expect(jsonRootRes.status).toBe(200);
      expect(jsonRootRes.headers.get("content-type")).toContain("application/json");
      const jsonRoot = (await jsonRootRes.json()) as { paymentRails: string[] };
      expect(jsonRoot.paymentRails).toContain("xmr402");

      // 2. Path B (Zero-Friction Wallet Polling): Request challenge -> get subaddress + monero: URI
      const vaultId = "obsidian_vault_01";
      const chalRes = await fetch(`${baseUrl}/relay/challenge`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ vaultId, rail: "xmr402", tierId: "pass-100mb" }),
      });
      expect(chalRes.status).toBe(200);
      const chal = (await chalRes.json()) as {
        challengeId: string;
        macaroon: string;
        subaddress: string;
        subaddrIndex: number;
        amountPiconero: string;
        amountXmr: string;
        moneroUri: string;
      };
      expect(chal.subaddrIndex).toBe(1);
      expect(chal.amountXmr).toBe("0.05");
      expect(chal.moneroUri).toContain(`monero:${chal.subaddress}?tx_amount=0.05`);

      // 2a. Claim before payment -> HTTP 202 Pending
      const unpaidRes = await fetch(`${baseUrl}/relay/claim`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: chal.macaroon }),
      });
      expect(unpaidRes.status).toBe(202);
      const unpaidBody = (await unpaidRes.json()) as { paid: boolean; receivedPiconero: string };
      expect(unpaidBody.paid).toBe(false);
      expect(unpaidBody.receivedPiconero).toBe("0");

      // 2b. Simulate 0-conf mempool tx arriving -> still HTTP 202 because minConfirmations=1
      const txid1 = randomBytes(32).toString("hex");
      mockRpc.transfers.push({
        txid: txid1,
        amount: DEFAULT_RELAY_TIERS["pass-100mb"].pricePiconero,
        confirmations: 0,
        inPool: true,
        height: 0,
        timestamp: Math.floor(Date.now() / 1000),
        subaddrIndex: chal.subaddrIndex,
      });
      const mempoolRes = await fetch(`${baseUrl}/relay/claim`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: chal.macaroon }),
      });
      expect(mempoolRes.status).toBe(202);
      const mempoolBody = (await mempoolRes.json()) as { paid: boolean; poolPiconero: string; reason: string };
      expect(mempoolBody.paid).toBe(false);
      expect(mempoolBody.poolPiconero).toBe(DEFAULT_RELAY_TIERS["pass-100mb"].pricePiconero);
      expect(mempoolBody.reason).toContain("mempool");

      // 2c. Confirm the transaction (1 confirmation) -> HTTP 200 with stateless `Bearer bwr1.<...>` pass!
      mockRpc.transfers[0]!.inPool = false;
      mockRpc.transfers[0]!.confirmations = 1;
      mockRpc.transfers[0]!.height = 1750421;
      const paidRes = await fetch(`${baseUrl}/relay/claim`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: chal.macaroon }),
      });
      expect(paidRes.status).toBe(200);
      const paidBody = (await paidRes.json()) as {
        paid: boolean;
        authorization: string;
        token: string;
        txid: string;
        quotaBytes: number;
      };
      expect(paidBody.paid).toBe(true);
      expect(paidBody.txid).toBe(txid1);
      expect(paidBody.authorization).toMatch(/^Bearer bwr1\./);
      expect(paidBody.quotaBytes).toBe(DEFAULT_RELAY_TIERS["pass-100mb"].quotaBytes);

      // 3. Encrypt & sync a real folder from Machine A using the `Bearer bwr1...` pass
      const vaultKey = generateVaultKey();
      writeFileSync(join(folderA, "roadmap.md"), "# Secret Roadmap\nZero-KYC blind sync via Monero.\n", "utf8");
      const clientA = new BlindVaultSyncClient({
        folderDir: folderA,
        relayUrl: baseUrl,
        vaultId,
        authHeader: paidBody.authorization,
        keyMaterial: { key: vaultKey },
      });
      const pushA = await clientA.syncOnce();
      expect(pushA.mintedChanges).toBe(1);
      expect(pushA.pushedBlocks).toBeGreaterThan(0);

      // 4. Restart the relay completely on the same `rootDir` (verifies `relay-secret.key` + `relay-state.json` persistence!)
      await new Promise<void>((r) => running.server.close(() => r()));
      running = bootRelay();
      await new Promise<void>((r) => running.server.listen(0, "127.0.0.1", r));
      port = (running.server.address() as AddressInfo).port;
      baseUrl = `http://127.0.0.1:${port}`;

      // Machine B pulls using the EXACT SAME `Bearer bwr1...` pass issued BEFORE the restart!
      const clientB = new BlindVaultSyncClient({
        folderDir: folderB,
        relayUrl: baseUrl,
        vaultId,
        authHeader: paidBody.authorization,
        keyMaterial: { key: vaultKey },
      });
      const pullB = await clientB.syncOnce();
      expect(pullB.restoredFiles).toBe(1);
      expect(readFileSync(join(folderB, "roadmap.md"), "utf8")).toContain("Zero-KYC blind sync via Monero.");

      // 5. Path A (Cryptographic OutProofV2) + Anti-Replay Protection
      const chal2Res = await fetch(`${baseUrl}/relay/challenge`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ vaultId: "agent_vault_02", rail: "xmr402", tierId: "pass-10mb" }),
      });
      const chal2 = (await chal2Res.json()) as {
        challengeId: string;
        macaroon: string;
        subaddress: string;
        amountPiconero: string;
      };
      const txid2 = randomBytes(32).toString("hex");
      const outProof2 = `OutProofV2${randomBytes(24).toString("hex")}`;
      mockRpc.proofs.push({
        txid: txid2,
        address: chal2.subaddress,
        message: chal2.challengeId,
        signature: outProof2,
        received: chal2.amountPiconero,
        confirmations: 2,
        inPool: false,
      });

      const outProofAuth = `XMR402 ${chal2.macaroon}:${txid2}:${outProof2}`;
      const okProofRes = await fetch(`${baseUrl}/v/agent_vault_02/quota`, {
        headers: { authorization: outProofAuth },
      });
      expect(okProofRes.status).toBe(200);

      // Replay attack: attempt to reuse the already-redeemed `txid1` against a fresh challenge!
      const chal3Res = await fetch(`${baseUrl}/relay/challenge`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ vaultId: "attacker_vault_03", rail: "xmr402", tierId: "pass-10mb" }),
      });
      const chal3 = (await chal3Res.json()) as {
        challengeId: string;
        macaroon: string;
        subaddress: string;
        amountPiconero: string;
      };
      const replayProof = `OutProofV2Replay${randomBytes(12).toString("hex")}`;
      mockRpc.proofs.push({
        txid: txid1, // <-- ALREADY REDEEMED by obsidian_vault_01!
        address: chal3.subaddress,
        message: chal3.challengeId,
        signature: replayProof,
        received: chal3.amountPiconero,
        confirmations: 5,
        inPool: false,
      });
      const replayRes = await fetch(`${baseUrl}/v/attacker_vault_03/quota`, {
        headers: { authorization: `XMR402 ${chal3.macaroon}:${txid1}:${replayProof}` },
      });
      expect(replayRes.status).toBe(402);
      const replayBody = (await replayRes.json()) as { reason: string };
      expect(replayBody.reason).toContain("already redeemed");

      // Bad credentials fail cleanly with HTTP 401 error
      const badClient = new MoneroWalletRpcClient({
        url: mockRpc.url,
        username: "viewonly",
        password: "wrong-password",
      });
      await expect(badClient.getVersion()).rejects.toThrow(/HTTP 401/);
    } finally {
      await new Promise<void>((r) => running.server.close(() => r()));
      await mockRpc.close();
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
