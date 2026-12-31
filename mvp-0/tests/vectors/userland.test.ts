import { describe, expect, it } from "vitest";
import {
  deriveTimelineBallFromPubKey,
  generateAuthorKeyPair,
  replayAuthenticatedTimeline,
  signInvite,
  signMint,
  signSnapshotBytes,
  verifySnapshotEnvelope,
  verifySignedInvite,
  verifySignedMint,
} from "../../userland/index.ts";
import { PERIOD2_ALPHABET } from "../../core/tuning/index.ts";
import { tunedLeafFromBytes } from "../../core/address/index.ts";
import { findEraNear, timelineBallsEqual } from "../../core/time/index.ts";
import { createInvite, createMint } from "../../core/record/index.ts";
import { bytesFromWord } from "../../core/codec/index.ts";

describe("M7 #userLand authorship envelope over v4 Prüfer molecules (outside core/)", () => {
  it("accepts untagged Ed25519 only and binds new signatures to the key's algorithm", () => {
    const bytes = Uint8Array.of(42);
    const legacy = generateAuthorKeyPair(undefined, "ed25519");
    const { algorithm: _old, ...untagged } = signSnapshotBytes(bytes, legacy);
    expect(verifySnapshotEnvelope(untagged)).toBe(true);
    expect(verifySnapshotEnvelope({ ...untagged, algorithm: "ml-dsa-87" })).toBe(false);
    const fresh = generateAuthorKeyPair();
    expect(fresh.algorithm).toBe("ml-dsa-87");
    const signed = signSnapshotBytes(bytes, fresh);
    expect(verifySnapshotEnvelope(signed)).toBe(true);
    const { algorithm: _tag, ...pq } = signed;
    expect(verifySnapshotEnvelope(pq)).toBe(false);
    expect(() => signSnapshotBytes(bytes, { ...legacy, algorithm: "ml-dsa-87" })).toThrow(/algorithm/);
  });

  it("signs, verifies, and rejects tampered v4 Mint and Invite envelopes", () => {
    const alice = generateAuthorKeyPair(27n);
    expect(alice.defaultTimeline.modulus).toBe(27n);
    expect(
      timelineBallsEqual(
        deriveTimelineBallFromPubKey(alice.publicKeyDer, { modulus: 27n }),
        alice.defaultTimeline,
      ),
    ).toBe(true);

    const place = tunedLeafFromBytes(new TextEncoder().encode("hi"), [PERIOD2_ALPHABET]);
    const era = findEraNear(place, 5000n, { timeline: alice.defaultTimeline })!;

    const mint = createMint({ p: era.cell.p, place });
    const signedMint = signMint(mint, alice);
    const check = verifySignedMint(signedMint, { timeline: alice.defaultTimeline });
    expect(check.signatureValid).toBe(true);
    expect(check.grooveConsistent).toBe(true);
    expect(check.inAuthorTimeline).toBe(true);

    // Tamper 1 byte in payload -> signature fails immediately
    const tamperedPayload = new Uint8Array(signedMint.payload);
    tamperedPayload[tamperedPayload.length - 1]! ^= 0xff;
    expect(
      verifySignedMint({ ...signedMint, payload: tamperedPayload }, { timeline: alice.defaultTimeline })
        .signatureValid,
    ).toBe(false);

    // Tamper 1 byte in signature -> fails immediately
    const tamperedSig = new Uint8Array(signedMint.signature);
    tamperedSig[0]! ^= 0x01;
    expect(
      verifySignedMint({ ...signedMint, signature: tamperedSig }, { timeline: alice.defaultTimeline })
        .signatureValid,
    ).toBe(false);

    // Invite round-trip
    const invite = createInvite({ timeline: alice.defaultTimeline, p: era.cell.p, place });
    const signedInvite = signInvite(invite, alice);
    const invCheck = verifySignedInvite(signedInvite);
    expect(invCheck.signatureValid).toBe(true);
    expect(invCheck.inGroove).toBe(true);
    // Cross-domain replay (passing a signed Invite into verifySignedMint) is rejected
    expect(
      verifySignedMint(signedInvite, { timeline: alice.defaultTimeline }).signatureValid,
    ).toBe(false);
  });

  it("demultiplexes interleaved Alice & Bob Prüfer streams in the same container and blocks spoofing", () => {
    const alice = generateAuthorKeyPair(243n); // 3^5
    const bob = generateAuthorKeyPair(243n);
    const mallory = generateAuthorKeyPair(243n);

    const bases = [PERIOD2_ALPHABET];
    const aliceWord = "ALICE";
    const bobWord = "BOB";

    const bag = [];
    let pCursor = 10000n;
    for (const ch of aliceWord) {
      const place = tunedLeafFromBytes(Uint8Array.of(ch.charCodeAt(0)), bases);
      const era = findEraNear(place, pCursor, { timeline: alice.defaultTimeline })!;
      const mint = createMint({ p: era.cell.p, place });
      bag.push(signMint(mint, alice));
      pCursor = era.cell.p + 1n;
    }

    let bobCursor = 10000n;
    for (const ch of bobWord) {
      const place = tunedLeafFromBytes(Uint8Array.of(ch.charCodeAt(0)), bases);
      const era = findEraNear(place, bobCursor, { timeline: bob.defaultTimeline })!;
      const mint = createMint({ p: era.cell.p, place });
      bag.push(signMint(mint, bob));
      bobCursor = era.cell.p + 1n;
    }

    // Mallory tries to inject 'X' onto Alice's Prüfer timeline!
    const spoofPlace = tunedLeafFromBytes(Uint8Array.of("X".charCodeAt(0)), bases);
    const spoofEra = findEraNear(spoofPlace, 10050n, { timeline: alice.defaultTimeline })!;
    const spoofMint = createMint({ p: spoofEra.cell.p, place: spoofPlace });
    bag.push(signMint(spoofMint, mallory));
    const forgedSig = signMint(spoofMint, mallory);
    bag.push({ ...forgedSig, authorPublicKey: alice.publicKeyDer });

    bag.reverse();
    const replayedAlice = replayAuthenticatedTimeline(
      bag,
      alice.publicKeyDer,
      alice.defaultTimeline,
    );
    const replayedBob = replayAuthenticatedTimeline(
      bag,
      bob.publicKeyDer,
      bob.defaultTimeline,
    );

    expect(
      replayedAlice.map((m) => String.fromCharCode(bytesFromWord(m.place.modelWord)[0]!)).join(""),
    ).toBe(aliceWord);
    expect(
      replayedBob.map((m) => String.fromCharCode(bytesFromWord(m.place.modelWord)[0]!)).join(""),
    ).toBe(bobWord);
  });
});
