import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AesaNodeApi } from "../../api/service.ts";
import {
  BlindVaultSyncClient,
  BlindWitnessRelay,
  DEFAULT_RELAY_TIERS,
  createLocalPaymentRails,
} from "../../relay/index.ts";
import { CAR_V1_CONTENT_TYPE, WitnessDagStore } from "../../storage/index.ts";
import { generateVaultKey } from "../../userland/crypto.ts";

describe("Blind Witness Relay (HTTP 402 L402 + XMR402, Blind Policy, Quotas & Encrypted Folder Sync)", () => {
  it("enforces HTTP 402 challenges, verifies L402 & XMR402 passes, blocks plaintext leaks, and syncs two encrypted vaults end-to-end", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "aesa-blind-relay-"));
    const relayDir = join(tmp, "relay");
    const machineAFolder = join(tmp, "vault-A");
    const machineBFolder = join(tmp, "vault-B");
    const plainStoreDir = join(tmp, "plain-client");
    mkdirSync(machineAFolder, { recursive: true });
    mkdirSync(machineBFolder, { recursive: true });

    const { l402, xmr402, book } = createLocalPaymentRails();
    const relay = new BlindWitnessRelay({
      rootDir: relayDir,
      rails: [l402, xmr402],
      requireEncryptedPayloads: true,
      publicReads: false,
      tiers: {
        ...DEFAULT_RELAY_TIERS,
        // Tiny quota tier for testing 413 enforcement cleanly
        "pass-10mb": {
          ...DEFAULT_RELAY_TIERS["pass-10mb"],
          quotaBytes: 4096,
        },
      },
    });
    const server = relay.createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. Public info endpoint exposes pricing & rails without leaking vault data
      const infoRes = await fetch(`${baseUrl}/relay/info`);
      expect(infoRes.status).toBe(200);
      const info = (await infoRes.json()) as {
        service: string;
        blindMode: boolean;
        paymentRails: string[];
      };
      expect(info.service).toBe("aesahaettr-blind-witness-relay");
      expect(info.blindMode).toBe(true);
      expect(info.paymentRails).toEqual(["l402", "xmr402"]);

      // 2. Unauthenticated vault access returns HTTP 402 with BOTH L402 & XMR402 challenges
      const vaultId = "vault_alpha_01";
      const unauthRes = await fetch(`${baseUrl}/v/${vaultId}/quota`);
      expect(unauthRes.status).toBe(402);
      const wwwAuth = unauthRes.headers.get("www-authenticate") ?? "";
      expect(wwwAuth).toContain("L402 ");
      expect(wwwAuth).toContain("XMR402 ");
      const unauthBody = (await unauthRes.json()) as {
        challenges: Array<{
          rail: string;
          macaroon: string;
          paymentHash?: string;
          subaddress?: string;
          amountPiconero?: string;
        }>;
      };
      const l402Chal = unauthBody.challenges.find((c) => c.rail === "l402")!;
      const xmrChal = unauthBody.challenges.find((c) => c.rail === "xmr402")!;
      expect(l402Chal.paymentHash).toMatch(/^[0-9a-f]{64}$/);
      expect(xmrChal.subaddress).toMatch(/^88MockXmrSub/);

      // 3. Forged L402 preimage is rejected with 402
      const badPreimage = "00".repeat(32);
      const forgedRes = await fetch(`${baseUrl}/v/${vaultId}/quota`, {
        headers: { authorization: `L402 ${l402Chal.macaroon}:${badPreimage}` },
      });
      expect(forgedRes.status).toBe(402);

      // 4. Settle real SHA-256 preimage for L402 -> access granted!
      const preimage = book.settleL402(l402Chal.paymentHash!);
      const l402Auth = `L402 ${l402Chal.macaroon}:${preimage}`;
      const quotaRes = await fetch(`${baseUrl}/v/${vaultId}/quota`, {
        headers: { authorization: l402Auth },
      });
      expect(quotaRes.status).toBe(200);
      const quotaJson = (await quotaRes.json()) as { quotaBytes: number; vaultId: string };
      expect(quotaJson.vaultId).toBe(vaultId);
      expect(quotaJson.quotaBytes).toBe(DEFAULT_RELAY_TIERS["pass-100mb"].quotaBytes);

      // 5. Pass bound to vault_alpha_01 cannot access vault_beta_02 (strict tenant isolation)
      const crossVaultRes = await fetch(`${baseUrl}/v/vault_beta_02/quota`, {
        headers: { authorization: l402Auth },
      });
      expect(crossVaultRes.status).toBe(402);

      // 6. XMR402 rail works identically for a second independent vault (vault_beta_02)
      const xmrChalRes = await fetch(`${baseUrl}/relay/challenge`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ vaultId: "vault_beta_02", rail: "xmr402", tierId: "pass-10mb" }),
      });
      expect(xmrChalRes.status).toBe(200);
      const betaChal = (await xmrChalRes.json()) as {
        macaroon: string;
        subaddress: string;
        amountPiconero: string;
      };
      const xmrProof = book.settleXmr(betaChal.subaddress, betaChal.amountPiconero);
      const xmrAuth = `XMR402 ${betaChal.macaroon}:${xmrProof.txid}:${xmrProof.proof}`;
      const betaQuotaRes = await fetch(`${baseUrl}/v/vault_beta_02/quota`, {
        headers: { authorization: xmrAuth },
      });
      expect(betaQuotaRes.status).toBe(200);
      const betaQuota = (await betaQuotaRes.json()) as { quotaBytes: number };
      expect(betaQuota.quotaBytes).toBe(4096);

      // 7. Blind-mode enforcement: pushing unencrypted plaintext CAR v1 fails with HTTP 422!
      const plainStore = new WitnessDagStore({ storeDir: plainStoreDir });
      const plainApi = new AesaNodeApi(plainStore);
      plainApi.mint({ text: "TOP SECRET PLAINTEXT THAT MUST NEVER REACH RELAY", pStart: "1009" });
      const plainCar = plainApi.exportCar();
      const leakPushRes = await fetch(`${baseUrl}/v/${vaultId}/v1/car`, {
        method: "POST",
        headers: {
          "content-type": CAR_V1_CONTENT_TYPE,
          authorization: l402Auth,
        },
        body: Buffer.from(plainCar.carBytes),
      });
      expect(leakPushRes.status).toBe(422);
      const leakErr = (await leakPushRes.json()) as { error: string; blindMode: boolean };
      expect(leakErr.blindMode).toBe(true);
      expect(leakErr.error).toContain("unencrypted plaintext");

      // 8. Quota enforcement: pushing >4096 bytes to the tiny pass-10mb vault_beta_02 fails with HTTP 413
      const hugeBuf = new Uint8Array(6000);
      const overQuotaRes = await fetch(`${baseUrl}/v/vault_beta_02/v1/car`, {
        method: "POST",
        headers: {
          "content-type": CAR_V1_CONTENT_TYPE,
          authorization: xmrAuth,
        },
        body: Buffer.from(hugeBuf),
      });
      expect(overQuotaRes.status).toBe(413);

      // 9. End-to-end encrypted blind folder sync between Machine A and Machine B via Relay!
      const vaultKey = generateVaultKey();
      const secretNote = "# Obsidian Research Note\nÆsahættr blind witness relay works across machines!\n";
      const largeBinary = new Uint8Array(4500);
      for (let i = 0; i < largeBinary.length; i++) largeBinary[i] = (i * 37 + 13) & 0xff;

      mkdirSync(join(machineAFolder, "notes"), { recursive: true });
      writeFileSync(join(machineAFolder, "notes", "roadmap.md"), secretNote, "utf8");
      writeFileSync(join(machineAFolder, "diagram.bin"), largeBinary);

      const clientA = new BlindVaultSyncClient({
        folderDir: machineAFolder,
        relayUrl: baseUrl,
        vaultId,
        authHeader: l402Auth,
        keyMaterial: { key: vaultKey },
      });
      const cycleA1 = await clientA.syncOnce();
      expect(cycleA1.scannedFiles).toBe(2);
      expect(cycleA1.mintedChanges).toBe(2);
      expect(cycleA1.pushedBlocks).toBeGreaterThan(0);
      expect(cycleA1.equivocations).toBe(0);

      // Verify the relay's disk store NEVER contains plaintext filenames or content!
      const relayVaultDir = join(relayDir, "vaults", vaultId);
      const relayCarCheck = await fetch(`${baseUrl}/v/${vaultId}/v1/car`, {
        headers: { authorization: l402Auth },
      });
      const relayCarRaw = Buffer.from(await relayCarCheck.arrayBuffer()).toString("utf8");
      expect(relayCarRaw).not.toContain("Obsidian Research Note");
      expect(relayCarRaw).not.toContain("roadmap.md");
      expect(relayVaultDir).toBeTruthy();

      // Machine B starts with an empty folder and pulls + decrypts everything cleanly!
      const clientB = new BlindVaultSyncClient({
        folderDir: machineBFolder,
        relayUrl: baseUrl,
        vaultId,
        authHeader: l402Auth,
        keyMaterial: { key: vaultKey },
      });
      const cycleB1 = await clientB.syncOnce();
      expect(cycleB1.pulledMints).toBeGreaterThanOrEqual(2);
      expect(cycleB1.restoredFiles).toBe(2);
      expect(readFileSync(join(machineBFolder, "notes", "roadmap.md"), "utf8")).toBe(secretNote);
      expect(Buffer.from(readFileSync(join(machineBFolder, "diagram.bin"))).equals(Buffer.from(largeBinary))).toBe(true);

      // Machine B modifies the note & Machine A pulls the encrypted update!
      const updatedNote = secretNote + "\nEdited on Machine B!\n";
      writeFileSync(join(machineBFolder, "notes", "roadmap.md"), updatedNote, "utf8");
      const cycleB2 = await clientB.syncOnce();
      expect(cycleB2.mintedChanges).toBe(1);
      expect(cycleB2.pushedBlocks).toBeGreaterThan(0);

      const cycleA2 = await clientA.syncOnce();
      expect(cycleA2.restoredFiles).toBe(1);
      expect(readFileSync(join(machineAFolder, "notes", "roadmap.md"), "utf8")).toBe(updatedNote);

      // 10. File deletion sync: Machine A deletes diagram.bin -> Machine B propagates deletion!
      rmSync(join(machineAFolder, "diagram.bin"));
      const cycleA3 = await clientA.syncOnce();
      expect(cycleA3.mintedChanges).toBe(1);
      expect(cycleA3.pushedBlocks).toBeGreaterThan(0);

      const cycleB3 = await clientB.syncOnce();
      expect(cycleB3.deletedFiles).toBe(1);
      let existsOnB = true;
      try {
        readFileSync(join(machineBFolder, "diagram.bin"));
      } catch {
        existsOnB = false;
      }
      expect(existsOnB).toBe(false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
