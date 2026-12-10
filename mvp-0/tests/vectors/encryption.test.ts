/**
 * `#userLand` AEAD Payload Encryption (`AES-256-GCM` raw key + `scrypt` passphrase)
 * and end-to-end encrypted mint/cut/query/verify/sync/CLI verification.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AesaNodeApi, createAesaApiServer } from "../../api/index.ts";
import { WitnessDagStore } from "../../storage/index.ts";
import {
  decodeVaultKey,
  encodeVaultKey,
  generateVaultKey,
  isEncryptedPayload,
  openPayload,
  openPayloadText,
  parseEncryptedPayload,
  sealPayload,
} from "../../userland/index.ts";

describe("Track #5 — #userLand AEAD encryption (AES-256-GCM + scrypt) across API, Sync & CLI", () => {
  it("seals, authenticates, and rejects tampering for both raw vault keys and scrypt passphrases", () => {
    const key = generateVaultKey();
    const b64 = encodeVaultKey(key);
    expect(decodeVaultKey(b64)).toEqual(key);

    const plaintext = "Confidential Mandelbrot coordinate payload — 🔒";
    const sealed = sealPayload(plaintext, { key }, { aad: "workspace:private" });
    expect(isEncryptedPayload(sealed)).toBe(true);
    const parsed = parseEncryptedPayload(sealed);
    expect(parsed).not.toBeNull();
    expect(parsed!.mode).toBe(0x01);
    expect(parsed!.salt).toBeNull();

    // Non-deterministic nonce -> distinct ciphertexts for identical plaintext
    const sealed2 = sealPayload(plaintext, { key }, { aad: "workspace:private" });
    expect(Buffer.from(sealed).equals(Buffer.from(sealed2))).toBe(false);

    // Valid open
    expect(openPayloadText(sealed, { key }, { aad: "workspace:private" })).toBe(plaintext);

    // Wrong AAD fails
    expect(() => openPayload(sealed, { key }, { aad: "workspace:other" })).toThrow();

    // Wrong key fails
    const otherKey = generateVaultKey();
    expect(() => openPayload(sealed, { key: otherKey }, { aad: "workspace:private" })).toThrow();

    // 1-bit ciphertext tamper fails
    const tampered = new Uint8Array(sealed);
    tampered[tampered.length - 1]! ^= 0x01;
    expect(() => openPayload(tampered, { key }, { aad: "workspace:private" })).toThrow();

    // Passphrase (scrypt) mode
    const sealedPass = sealPayload("secret diary entry", { passphrase: "correct horse battery staple" });
    const parsedPass = parseEncryptedPayload(sealedPass);
    expect(parsedPass!.mode).toBe(0x02);
    expect(parsedPass!.salt?.length).toBe(16);
    expect(openPayloadText(sealedPass, { passphrase: "correct horse battery staple" })).toBe(
      "secret diary entry",
    );
    expect(() => openPayload(sealedPass, { passphrase: "wrong passphrase" })).toThrow();
    expect(() => openPayload(sealedPass, { key })).toThrow();
  });

  it("mints encrypted molecules + media, replicates blind over HTTP sync, and decrypts only with the vault key", async () => {
    const key = encodeVaultKey(generateVaultKey());
    const storeA = new WitnessDagStore();
    const apiA = new AesaNodeApi(storeA);

    // Encrypted single mint + encrypted CutProfile mint + encrypted media pointer
    const single = apiA.mint({
      text: "top-secret-alpha",
      encryptKey: key,
      pStart: 1009n,
    });
    expect(single.mint.encrypted).toBe(true);
    expect(single.mint.decodedUtf8).toBeNull();
    expect(single.mint.label).not.toContain("top-secret-alpha");

    const cut = apiA.mintCut({
      text: "classified launch coordinates",
      profile: "aesa-cut-v1-default",
      passphrase: "my-private-passphrase",
      pStart: 5003n,
    });
    expect(cut.mints.length).toBe(3);
    expect(cut.mints.every((m) => m.encrypted && m.decodedUtf8 === null)).toBe(true);

    const secretMediaBytes = new TextEncoder().encode("binary-confidential-document-payload");
    const mediaCut = apiA.mintCut({
      bytesBase64: Buffer.from(secretMediaBytes).toString("base64"),
      profile: "aesa-cut-v1-media",
      filename: "vault.bin",
      encryptKey: key,
      pStart: 9001n,
    });
    expect(mediaCut.kind).toBe("media");
    expect(mediaCut.manifestCid).toBeTruthy();

    // Sync blind over HTTP to Node B (Node B holds NO decryption keys)
    const srvA = createAesaApiServer(apiA, { bearerToken: "lan-sync-token" });
    await new Promise<void>((resolve) => srvA.listen(0, "127.0.0.1", resolve));
    const portA = (srvA.address() as AddressInfo).port;
    const urlA = `http://127.0.0.1:${portA}`;

    try {
      const storeB = new WitnessDagStore();
      const apiB = new AesaNodeApi(storeB);
      const sync = await apiB.syncPullFromPeer(urlA, { bearerToken: "lan-sync-token" });
      expect(sync.importedMints).toBe(5);
      expect(sync.importedMediaBlocks).toBeGreaterThanOrEqual(2);
      expect(sync.equivocations.length).toBe(0);

      // Without key: all synced leaves verify structurally (core/ grooves valid) but expose zero plaintext
      const blindQuery = apiB.query();
      expect(blindQuery.total).toBe(5);
      expect(blindQuery.mints.every((m) => m.decodedUtf8 === null)).toBe(true);

      // With vault key: decrypts the key-sealed leaf & media blob cleanly
      const unlockedKey = apiB.query({ decryptKey: key, textContains: "top-secret-alpha" });
      expect(unlockedKey.mints.length).toBe(1);
      expect(unlockedKey.mints[0]!.decodedUtf8).toBe("top-secret-alpha");

      const replicatedMedia = apiB.getMedia(mediaCut.manifestCid!);
      expect(replicatedMedia).not.toBeNull();
      expect(isEncryptedPayload(replicatedMedia!.bytes)).toBe(true);
      expect(openPayloadText(replicatedMedia!.bytes, { key: decodeVaultKey(key) })).toBe(
        "binary-confidential-document-payload",
      );

      // With passphrase: decrypts the passphrase-sealed CutProfile leaves cleanly
      const unlockedPass = apiB.query({
        passphrase: "my-private-passphrase",
        textContains: "coordinates",
      });
      expect(unlockedPass.mints.length).toBe(1);
      expect(unlockedPass.mints[0]!.decodedUtf8).toBe("coordinates");

      // Standalone verify also supports decryptKey
      const verBlind = apiB.verify({ wireHex: single.mint.wireHex });
      expect(verBlind.valid).toBe(true);
      expect(verBlind.encrypted).toBe(true);
      expect(verBlind.decodedUtf8).toBeNull();

      const verOpen = apiB.verify({ wireHex: single.mint.wireHex, decryptKey: key });
      expect(verOpen.valid).toBe(true);
      expect(verOpen.encrypted).toBe(true);
      expect(verOpen.decodedUtf8).toBe("top-secret-alpha");
    } finally {
      await new Promise<void>((resolve) => srvA.close(() => resolve()));
    }
  });

  it("supports CLI keygen + encrypted mint + encrypted query round-trip", () => {
    const dir = mkdtempSync(join(tmpdir(), "aesa-cli-enc-"));
    const cliPath = join(process.cwd(), "cli", "aesa.ts");
    try {
      const keyJson = JSON.parse(
        execFileSync(process.execPath, ["--experimental-strip-types", cliPath, "keygen"], {
          encoding: "utf8",
        }),
      ) as { keyBase64Url: string };
      expect(keyJson.keyBase64Url.length).toBe(43);

      const mintOut = JSON.parse(
        execFileSync(
          process.execPath,
          [
            "--experimental-strip-types",
            cliPath,
            "mint",
            "cli encrypted note",
            "--key",
            keyJson.keyBase64Url,
            "--store",
            dir,
          ],
          { encoding: "utf8" },
        ),
      ) as { mint: { encrypted: boolean; decodedUtf8: string | null } };
      expect(mintOut.mint.encrypted).toBe(true);
      expect(mintOut.mint.decodedUtf8).toBeNull();

      const queryOpen = JSON.parse(
        execFileSync(
          process.execPath,
          [
            "--experimental-strip-types",
            cliPath,
            "query",
            "--key",
            keyJson.keyBase64Url,
            "--store",
            dir,
          ],
          { encoding: "utf8" },
        ),
      ) as { mints: Array<{ decodedUtf8: string | null; encrypted: boolean }> };
      expect(queryOpen.mints.length).toBe(1);
      expect(queryOpen.mints[0]!.encrypted).toBe(true);
      expect(queryOpen.mints[0]!.decodedUtf8).toBe("cli encrypted note");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
