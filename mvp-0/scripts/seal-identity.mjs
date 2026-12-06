#!/usr/bin/env node
/**
 * Seal or verify ABF identity material + optional defensive genesis commitment.
 *
 * Public outputs  → <repo>/identity/   (SPKI + detached signatures)
 * Private outputs → <coldDir>/         (outside the repository; default: ../aesahaettr-cold)
 *
 * Usage:
 *   node mvp-0/scripts/seal-identity.mjs --verify
 *   node mvp-0/scripts/seal-identity.mjs [--cold /absolute/path/to/cold]
 *   node mvp-0/scripts/seal-identity.mjs -f|--force [--cold ...]   # re-seal (destructive)
 *
 * Creation is refused if identity/ is already populated, unless -f/--force is set.
 */

import {
  createHash,
  generateKeyPairSync,
  sign,
  verify,
  createPrivateKey,
  createPublicKey,
} from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  chmodSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const IDENTITY_DIR = join(REPO_ROOT, "identity");

const DOMAIN_AUTH = "aesahaettr:identity:authorship:v1";
const DOMAIN_COIN = "aesahaettr:coin-genesis:v1";

function argVal(flag) {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : undefined;
}

function hasFlag(...flags) {
  return flags.some((f) => process.argv.includes(f));
}

/** Public artifacts that mean a live seal already exists (do not clobber by default). */
function identityAlreadySealed() {
  return (
    existsSync(join(IDENTITY_DIR, "abf-ed25519.spki.pem")) ||
    existsSync(join(IDENTITY_DIR, "abf-ml-dsa-65.spki.pem")) ||
    existsSync(join(IDENTITY_DIR, "abf-fingerprints.json")) ||
    existsSync(join(IDENTITY_DIR, "statements", "authorship.txt"))
  );
}

function sha256Hex(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function fingerprintSpki(keyObject, label) {
  // KeyObject from generateKeyPairSync('…').publicKey is already a public KeyObject.
  const der = keyObject.export({ type: "spki", format: "der" });
  return {
    algorithm: label,
    spkiSha256: sha256Hex(der),
    spkiDerBase64: Buffer.from(der).toString("base64"),
    spkiPem: keyObject.export({ type: "spki", format: "pem" }).toString(),
  };
}

function writePrivate(path, contents) {
  writeFileSync(path, contents, { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    /* windows / exotic fs */
  }
}

/**
 * Deterministic pretty-JSON with recursively sorted object keys.
 * (Do NOT use JSON.stringify's array-replacer form — it strips nested keys
 * that are absent from the top-level key list, which hollowed genesis once.)
 */
function sortKeysDeep(value) {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === "object") {
    const out = {};
    for (const k of Object.keys(value).sort()) {
      out[k] = sortKeysDeep(value[k]);
    }
    return out;
  }
  return value;
}

function canonicalJson(value) {
  return JSON.stringify(sortKeysDeep(value), null, 2) + "\n";
}

function buildAuthorshipStatement(fps) {
  return [
    `${DOMAIN_AUTH}`,
    ``,
    `I am ABF (affineBottFock), principal author and architect of Æsahættr.`,
    ``,
    `Project: Æsahættr (Subtle Knife)`,
    `Domain:  https://aesahaettr.com`,
    `GitHub:  https://github.com/affineBottFock/aesahaettr`,
    ``,
    `This repository, its mathematical core (mvp-0/core v0.4), Layer-1 Witness DAG,`,
    `#camSphere Lorentz viewer, paper, and documentation are authored / directed by me.`,
    ``,
    `Identity public-key fingerprints (SHA-256 of SPKI DER):`,
    `  ed25519:  ${fps.ed25519.spkiSha256}`,
    `  ml-dsa-65: ${fps.mlDsa65.spkiSha256}`,
    ``,
    `Any later statement, release tag, coin genesis reveal, or treasury rotation that`,
    `verifies under either of these keys (or a successor key signed by both) is mine.`,
    ``,
  ].join("\n");
}

function seal() {
  const force = hasFlag("-f", "--force");
  if (identityAlreadySealed() && !force) {
    console.error(
      [
        "identity/ is already sealed; creation aborted.",
        "  Verify:  node mvp-0/scripts/seal-identity.mjs --verify",
        "  Re-seal: node mvp-0/scripts/seal-identity.mjs -f|--force",
      ].join("\n"),
    );
    process.exit(1);
  }

  const coldDir = resolve(argVal("--cold") ?? join(REPO_ROOT, "..", "aesahaettr-cold"));
  if (coldDir.startsWith(REPO_ROOT + "/") || coldDir === REPO_ROOT) {
    throw new Error("Cold directory must be outside the repository root (pass --cold).");
  }

  mkdirSync(IDENTITY_DIR, { recursive: true });
  mkdirSync(join(IDENTITY_DIR, "statements"), { recursive: true });
  mkdirSync(coldDir, { recursive: true, mode: 0o700 });

  // --- Identity keys (publish public halves; cold-store private) ---
  const idEd = generateKeyPairSync("ed25519");
  const idPq = generateKeyPairSync("ml-dsa-65");
  const fps = {
    ed25519: fingerprintSpki(idEd.publicKey, "ed25519"),
    mlDsa65: fingerprintSpki(idPq.publicKey, "ml-dsa-65"),
  };

  writeFileSync(join(IDENTITY_DIR, "abf-ed25519.spki.pem"), fps.ed25519.spkiPem);
  writeFileSync(join(IDENTITY_DIR, "abf-ml-dsa-65.spki.pem"), fps.mlDsa65.spkiPem);
  writeFileSync(
    join(IDENTITY_DIR, "abf-fingerprints.json"),
    JSON.stringify(
      {
        subject: "ABF / affineBottFock",
        project: "aesahaettr",
        domain: "https://aesahaettr.com",
        github: "https://github.com/affineBottFock/aesahaettr",
        keys: {
          ed25519: { spkiSha256: fps.ed25519.spkiSha256 },
          "ml-dsa-65": { spkiSha256: fps.mlDsa65.spkiSha256 },
        },
      },
      null,
      2,
    ) + "\n",
  );

  writePrivate(
    join(coldDir, "abf-ed25519.pkcs8.pem"),
    idEd.privateKey.export({ type: "pkcs8", format: "pem" }),
  );
  writePrivate(
    join(coldDir, "abf-ml-dsa-65.pkcs8.pem"),
    idPq.privateKey.export({ type: "pkcs8", format: "pem" }),
  );

  const authorship = buildAuthorshipStatement(fps);
  writeFileSync(join(IDENTITY_DIR, "statements", "authorship.txt"), authorship);
  const authorshipBytes = Buffer.from(authorship, "utf8");
  const authorshipEdSig = sign(null, authorshipBytes, idEd.privateKey);
  const authorshipPqSig = sign(null, authorshipBytes, idPq.privateKey);
  writeFileSync(join(IDENTITY_DIR, "statements", "authorship.ed25519.sig"), authorshipEdSig);
  writeFileSync(join(IDENTITY_DIR, "statements", "authorship.ml-dsa-65.sig"), authorshipPqSig);
  writeFileSync(
    join(IDENTITY_DIR, "statements", "authorship.sigs.json"),
    JSON.stringify(
      {
        domain: DOMAIN_AUTH,
        messageFile: "authorship.txt",
        encoding: "raw-bytes-of-utf8-file",
        signatures: {
          ed25519: { file: "authorship.ed25519.sig", sha256: sha256Hex(authorshipEdSig) },
          "ml-dsa-65": { file: "authorship.ml-dsa-65.sig", sha256: sha256Hex(authorshipPqSig) },
        },
      },
      null,
      2,
    ) + "\n",
  );

  // --- Blind coin / mint-authority commitment (reveal later) ---
  const coinEd = generateKeyPairSync("ed25519");
  const coinPq = generateKeyPairSync("ml-dsa-65");
  const coinEdFp = fingerprintSpki(coinEd.publicKey, "ed25519");
  const coinPqFp = fingerprintSpki(coinPq.publicKey, "ml-dsa-65");

  const sealed = {
    domain: DOMAIN_COIN,
    version: 1,
    purpose:
      "official-mint-and-treasury-authority-for-any-future-aesahaettr-cryptographic-asset",
    createdAt: new Date().toISOString(),
    binding:
      "Any coin, token, L2 asset, or treasury claiming to be official Æsahættr MUST use mint/treasury authority whose SPKI digests match genesis.ed25519.spkiSha256 and genesis.ml-dsa-65.spkiSha256 below (or a successor authority certificate signed by BOTH of those genesis keys AND by the ABF identity keys).",
    genesis: {
      ed25519: {
        spkiSha256: coinEdFp.spkiSha256,
        spkiPem: coinEdFp.spkiPem,
      },
      "ml-dsa-65": {
        spkiSha256: coinPqFp.spkiSha256,
        spkiPem: coinPqFp.spkiPem,
      },
    },
    supersession:
      "A later sealed commitment may replace this one only if signed by the ABF identity keys and it includes field supersedesCommitmentSha256 equal to this commitment's digest.",
  };

  const sealedCanonical = canonicalJson(sealed);
  // Guard against hollow commitments (nested-key stripping bugs, etc.).
  const sealedRoundTrip = JSON.parse(sealedCanonical);
  if (
    !sealedRoundTrip.genesis?.ed25519?.spkiSha256 ||
    !sealedRoundTrip.genesis?.["ml-dsa-65"]?.spkiSha256
  ) {
    throw new Error(
      "Refusing to seal: canonical sealed JSON lost genesis SPKI digests (canonicalJson bug?).",
    );
  }
  if (sealedRoundTrip.genesis.ed25519.spkiSha256 !== coinEdFp.spkiSha256) {
    throw new Error("Refusing to seal: ed25519 genesis digest mismatch after canonicalization.");
  }
  if (sealedRoundTrip.genesis["ml-dsa-65"].spkiSha256 !== coinPqFp.spkiSha256) {
    throw new Error("Refusing to seal: ml-dsa-65 genesis digest mismatch after canonicalization.");
  }
  const commitmentDigest = sha256Hex(Buffer.from(sealedCanonical, "utf8"));

  writePrivate(join(coldDir, "coin-genesis-v1.sealed.json"), sealedCanonical);
  writePrivate(
    join(coldDir, "coin-genesis-v1-ed25519.pkcs8.pem"),
    coinEd.privateKey.export({ type: "pkcs8", format: "pem" }),
  );
  writePrivate(
    join(coldDir, "coin-genesis-v1-ml-dsa-65.pkcs8.pem"),
    coinPq.privateKey.export({ type: "pkcs8", format: "pem" }),
  );

  const commitmentPublic = {
    domain: DOMAIN_COIN,
    version: 1,
    algorithm: "sha256",
    digest: commitmentDigest,
    createdAt: sealed.createdAt,
    reveal:
      "To open: publish coin-genesis-v1.sealed.json such that SHA-256(utf8 bytes) === digest. Do NOT publish the PKCS#8 private keys. Verify both ABF identity signatures over commitment-v1.txt.",
    note:
      "This is a blind commitment: genesis public keys are NOT revealed until launch. Anyone can verify an official Æsahættr asset later by checking the reveal against this digest and the ABF signatures.",
  };
  writeFileSync(
    join(IDENTITY_DIR, "statements", "coin-commitment-v1.json"),
    JSON.stringify(commitmentPublic, null, 2) + "\n",
  );

  const commitmentMessage = [
    `${DOMAIN_COIN}`,
    ``,
    `Blind commitment to the official Æsahættr coin/token mint & treasury authority.`,
    ``,
    `commitmentAlgorithm: sha256`,
    `commitmentDigest: ${commitmentDigest}`,
    `createdAt: ${sealed.createdAt}`,
    ``,
    `I, ABF (affineBottFock), commit that any future official Æsahættr cryptographic asset`,
    `will open this commitment (or a successor commitment signed by my identity keys that`,
    `explicitly supersedes this digest). Assets that cannot open a valid ABF commitment`,
    `are not official.`,
    ``,
  ].join("\n");
  writeFileSync(join(IDENTITY_DIR, "statements", "commitment-v1.txt"), commitmentMessage);
  const commitmentBytes = Buffer.from(commitmentMessage, "utf8");
  const commitmentEdSig = sign(null, commitmentBytes, idEd.privateKey);
  const commitmentPqSig = sign(null, commitmentBytes, idPq.privateKey);
  writeFileSync(join(IDENTITY_DIR, "statements", "commitment-v1.ed25519.sig"), commitmentEdSig);
  writeFileSync(join(IDENTITY_DIR, "statements", "commitment-v1.ml-dsa-65.sig"), commitmentPqSig);

  // sanity self-check
  if (!verify(null, authorshipBytes, idEd.publicKey, authorshipEdSig)) {
    throw new Error("ed25519 authorship self-verify failed");
  }
  if (!verify(null, authorshipBytes, idPq.publicKey, authorshipPqSig)) {
    throw new Error("ml-dsa-65 authorship self-verify failed");
  }
  if (!verify(null, commitmentBytes, idEd.publicKey, commitmentEdSig)) {
    throw new Error("ed25519 commitment self-verify failed");
  }
  if (!verify(null, commitmentBytes, idPq.publicKey, commitmentPqSig)) {
    throw new Error("ml-dsa-65 commitment self-verify failed");
  }

  writeFileSync(
    join(coldDir, "README-COLD.txt"),
    [
      "Æsahættr cold storage (private material; not part of the public repository)",
      "",
      "abf-ed25519.pkcs8.pem          — ABF identity signing key (classical)",
      "abf-ml-dsa-65.pkcs8.pem        — ABF identity signing key (post-quantum)",
      "coin-genesis-v1.sealed.json    — sealed reveal payload (public only if/when disclosed)",
      "coin-genesis-v1-ed25519.pkcs8.pem",
      "coin-genesis-v1-ml-dsa-65.pkcs8.pem — genesis mint/treasury private keys",
      "",
      `Public commitment digest: ${commitmentDigest}`,
      "",
      "Verify published identity/: node mvp-0/scripts/seal-identity.mjs --verify",
      "",
    ].join("\n"),
  );

  console.log(
    JSON.stringify(
      {
        ok: true,
        identityDir: IDENTITY_DIR,
        coldDir,
        fingerprints: {
          ed25519: fps.ed25519.spkiSha256,
          "ml-dsa-65": fps.mlDsa65.spkiSha256,
        },
        coinCommitmentSha256: commitmentDigest,
      },
      null,
      2,
    ),
  );
}

function verifyAll() {
  const authorship = readFileSync(join(IDENTITY_DIR, "statements", "authorship.txt"));
  const commitmentMsg = readFileSync(join(IDENTITY_DIR, "statements", "commitment-v1.txt"));
  const edPub = createPublicKey(readFileSync(join(IDENTITY_DIR, "abf-ed25519.spki.pem")));
  const pqPub = createPublicKey(readFileSync(join(IDENTITY_DIR, "abf-ml-dsa-65.spki.pem")));
  const edAuthSig = readFileSync(join(IDENTITY_DIR, "statements", "authorship.ed25519.sig"));
  const pqAuthSig = readFileSync(join(IDENTITY_DIR, "statements", "authorship.ml-dsa-65.sig"));
  const edCommitSig = readFileSync(join(IDENTITY_DIR, "statements", "commitment-v1.ed25519.sig"));
  const pqCommitSig = readFileSync(join(IDENTITY_DIR, "statements", "commitment-v1.ml-dsa-65.sig"));
  const commitmentMeta = JSON.parse(
    readFileSync(join(IDENTITY_DIR, "statements", "coin-commitment-v1.json"), "utf8"),
  );

  const results = {
    authorshipEd25519: verify(null, authorship, edPub, edAuthSig),
    authorshipMlDsa65: verify(null, authorship, pqPub, pqAuthSig),
    commitmentEd25519: verify(null, commitmentMsg, edPub, edCommitSig),
    commitmentMlDsa65: verify(null, commitmentMsg, pqPub, pqCommitSig),
    commitmentDigestInMessage: commitmentMsg.toString("utf8").includes(commitmentMeta.digest),
  };

  // Optional reveal check if sealed file path provided
  const revealPath = argVal("--reveal");
  if (revealPath) {
    const sealedBytes = readFileSync(resolve(revealPath));
    results.revealSha256 = sha256Hex(sealedBytes);
    results.revealMatchesCommitment = results.revealSha256 === commitmentMeta.digest;
  }

  const ok = Object.entries(results)
    .filter(([k]) => k !== "revealSha256")
    .every(([, v]) => v === true || v === undefined);

  console.log(JSON.stringify({ ok, ...results, commitmentDigest: commitmentMeta.digest }, null, 2));
  if (!ok) process.exitCode = 1;
}

if (process.argv.includes("--verify")) {
  if (!existsSync(join(IDENTITY_DIR, "abf-ed25519.spki.pem"))) {
    console.error("identity/ not sealed yet");
    process.exit(1);
  }
  verifyAll();
} else {
  seal();
}
