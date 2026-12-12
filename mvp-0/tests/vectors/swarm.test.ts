import { describe, expect, it } from "vitest";
import {
  bytesToHex,
  createSignedNostrEvent,
  generateNostrKeypair,
  getPublicKeyHex,
  hexToBytes,
  schnorrSign,
  schnorrVerify,
  verifyNostrEvent,
} from "../../view/nostr-sign.ts";
import {
  NOSTR_KIND_DEADDROP,
  NOSTR_KIND_SIGNAL,
  RtcCarAssembler,
  chunkCarForRtc,
  normalizeSwarmRoom,
  parseSwarmDeadDrop,
  parseSwarmSignal,
  roomTopicTag,
  shouldInitiateOffer,
} from "../../view/swarm-protocol.ts";
import { BrowserWitnessDagStore, encodeCarV1Sync } from "../../view/browser-store.ts";
import { CODEC_RAW, computeCidV1Async, encodeDagJsonBlockAsync } from "../../storage/cid-codec.ts";
import { allocateNamedBaseMinibrot, mintAndLandPlace } from "../../view/scene.ts";
import { ROOT_TIMELINE } from "../../core/time/index.ts";

describe("Serverless Browser Swarm (BIP-340 Nostr + WebRTC CAR chunking + Browser DAG verification)", () => {
  it("matches official BIP-340 Schnorr test vector #0", () => {
    // Official BIP-340 test vector 0:
    // secret key = 0x0000...0003
    // pubkey     = F9308A019258C31049344F85F89D5229B531C845836F99B08601F113BCE036F9
    // msg        = 0000...0000
    // aux_rand   = 0000...0000
    // sig        = E907831F80848D1069A5371B402410364BDF1C5F8307B0084C55F1CE2DCA8215
    //              25F66A4A85EA8B71E482A74F382D2CE5EBEEE8FDB2172F477DF4900D310536C0
    const sk = hexToBytes("0000000000000000000000000000000000000000000000000000000000000003");
    const msg = new Uint8Array(32);
    const aux = new Uint8Array(32);
    const expectedPub = "f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9";
    const expectedSig =
      "e907831f80848d1069a5371b402410364bdf1c5f8307b0084c55f1ce2dca8215" +
      "25f66a4a85ea8b71e482a74f382d2ce5ebeee8fdb2172f477df4900d310536c0";

    const pub = getPublicKeyHex(sk);
    expect(pub).toBe(expectedPub);

    const sig = schnorrSign(msg, sk, aux);
    expect(bytesToHex(sig)).toBe(expectedSig);
    expect(schnorrVerify(sig, msg, hexToBytes(pub))).toBe(true);

    // Flip 1 bit of sig -> must fail verification
    const tampered = sig.slice();
    tampered[0] = tampered[0]! ^ 0x01;
    expect(schnorrVerify(tampered, msg, hexToBytes(pub))).toBe(false);
  });

  it("signs and verifies NIP-01 Nostr events and rejects tampered content", () => {
    const kp = generateNostrKeypair();
    expect(kp.privKey.length).toBe(32);
    expect(kp.pubkeyHex.length).toBe(64);

    const ev = createSignedNostrEvent(
      {
        kind: NOSTR_KIND_SIGNAL,
        tags: [["t", roomTopicTag("Commons!")]],
        content: JSON.stringify({
          type: "hello",
          headCid: "baguqeeraexample",
          mintCount: 3,
          spectrum: null,
          ts: 1700000000000,
        }),
      },
      kp.privKey,
    );

    expect(verifyNostrEvent(ev)).toBe(true);
    expect(parseSwarmSignal(ev.content)?.type).toBe("hello");

    // Tamper with content without re-signing -> rejected
    expect(verifyNostrEvent({ ...ev, content: ev.content + " " })).toBe(false);
    // Tamper with pubkey -> rejected
    expect(verifyNostrEvent({ ...ev, pubkey: "0".repeat(64) })).toBe(false);
  });

  it("normalizes room names, breaks offer glare deterministically, and parses dead-drops", () => {
    expect(normalizeSwarmRoom("  My Room!!  ")).toBe("myroom");
    expect(normalizeSwarmRoom("")).toBe("commons");
    expect(roomTopicTag("Prufer-3:1")).toBe("aesa-sky-v1:prufer-3:1");

    expect(shouldInitiateOffer("0001", "ffff")).toBe(true);
    expect(shouldInitiateOffer("ffff", "0001")).toBe(false);
    expect(shouldInitiateOffer("aaaa", "aaaa")).toBe(false);

    const dropJson = JSON.stringify({
      v: 1,
      kind: "aesa-wire-drop",
      room: "commons",
      headCid: "baguqee123",
      mintCount: 2,
      wiresHex: ["04010203"],
    });
    const parsed = parseSwarmDeadDrop(dropJson);
    expect(parsed).not.toBeNull();
    expect(parsed?.room).toBe("commons");
    expect(parsed?.wiresHex).toEqual(["04010203"]);

    // Reject invalid kind or non-hex wires
    expect(parseSwarmDeadDrop(JSON.stringify({ v: 1, kind: "other", wiresHex: ["aa"] }))).toBeNull();
    expect(parseSwarmDeadDrop(JSON.stringify({ v: 1, kind: "aesa-wire-drop", wiresHex: ["zzz"] }))).toBeNull();
    expect(NOSTR_KIND_DEADDROP).toBe(30078);
  });

  it("chunks and reassembles IPLD CAR v1 archives over WebRTC DataChannels and merges into BrowserWitnessDagStore", async () => {
    const storeA = new BrowserWitnessDagStore();
    await storeA.init();

    const pkt1 = mintAndLandPlace({
      presetId: "root",
      timeline: ROOT_TIMELINE,
      mode: "text",
      text: "webrtc-star-1",
      pStart: 1009n,
      searchCellBits: 6,
    });
    const pkt2 = mintAndLandPlace({
      presetId: "p2",
      timeline: ROOT_TIMELINE,
      mode: "text",
      text: "webrtc-star-2",
      pStart: 1511n,
      searchCellBits: 6,
    });

    const m1 = await storeA.putMintWire(hexToBytes(pkt1.wireHex));
    const m2 = await storeA.putMintWire(hexToBytes(pkt2.wireHex));
    const snapA = await storeA.commitSnapshot({
      mintCids: [m1.cid, m2.cid],
      reason: "mint-close",
      note: "Peer A sky",
    });

    const carA = storeA.exportCarV1();
    expect(carA.length).toBeGreaterThan(100);

    // Chunk with tiny 64-byte chunk size to exercise multi-chunk WebRTC reassembly
    const frames = chunkCarForRtc(carA, "tx-1", snapA.cid, 64);
    expect(frames.length).toBeGreaterThan(4);

    const assembler = new RtcCarAssembler();
    let reassembled: Uint8Array | null = null;
    for (const f of frames) {
      const done = assembler.handleMessage(f);
      if (done) reassembled = done.carBytes;
    }
    expect(reassembled).not.toBeNull();
    expect(bytesToHex(reassembled!)).toBe(bytesToHex(carA));

    // Peer B imports the reassembled CAR v1 and verifies all CIDv1 + Layer-0 grooves
    const storeB = new BrowserWitnessDagStore();
    await storeB.init();
    const res = await storeB.importCarV1(reassembled!, {
      pinToActiveWorkspace: true,
      note: "WebRTC peer A",
    });
    expect(res.importedMints).toBe(2);
    expect(res.rejectedMints).toBe(0);
    expect(res.importedWiresHex.length).toBe(2);
    expect(storeB.collectReachableMints().length).toBe(2);
  });

  it("quarantines and rejects a forged/composite-tick mint inside an untrusted CAR v1", async () => {
    // Construct a malicious CAR v1 directly (bypassing honest putMintWire) containing
    // 1 honest mint + 1 forged mint whose prime tick byte was flipped to a composite number.
    const validPkt = mintAndLandPlace({
      presetId: "root",
      timeline: ROOT_TIMELINE,
      mode: "text",
      text: "honest-star",
      pStart: 1009n,
      searchCellBits: 6,
    });
    const okWire = hexToBytes(validPkt.wireHex);
    const forgedWire = okWire.slice();
    forgedWire[2] = forgedWire[2]! ^ 0x01; // composite tick

    const okCid = await computeCidV1Async(okWire, CODEC_RAW);
    const badCid = await computeCidV1Async(forgedWire, CODEC_RAW);
    const fakeSnap = await encodeDagJsonBlockAsync({
      version: 1,
      trigger: "mint-close",
      workspace: "evil",
      createdAt: new Date().toISOString(),
      prevCIDs: [],
      mintCIDs: [okCid, badCid],
      spectrum: {
        bins: 32,
        power: new Array(32).fill(0),
        mintCount: 2,
        emptyVisitFraction: 0,
        maxDepth: 0,
      },
    });

    const mixedCar = encodeCarV1Sync(
      [fakeSnap.cid],
      [
        { cid: fakeSnap.cid, bytes: fakeSnap.bytes },
        { cid: okCid, bytes: okWire },
        { cid: badCid, bytes: forgedWire },
      ],
    );

    const receiver = new BrowserWitnessDagStore();
    await receiver.init();
    const res = await receiver.importCarV1(mixedCar, {
      pinToActiveWorkspace: true,
      note: "Untrusted swarm peer",
    });

    expect(res.rejectedMints).toBe(1);
    expect(res.importedMints).toBe(1);
    const reachable = receiver.collectReachableMints();
    expect(reachable.length).toBe(1);
    expect(reachable[0]!.cid).toBe(okCid);
  });

  it("persists and merges custom baseLabels across BrowserWitnessDagStore and Nostr dead-drops", async () => {
    const storeA = new BrowserWitnessDagStore();
    await storeA.init();
    await storeA.rememberBaseLabels([
      { B0: "00101", B1: "00110", label: "P5" },
      { B0: "01", B1: "10", label: "Mandarin" },
    ]);
    // Auto-generated P5 label is ignored, custom "Mandarin" is retained at full path
    expect(storeA.getBaseLabelForPath("00101:00110")).toBeUndefined();
    expect(storeA.getBaseLabelForPath("00101:00110/01:10")).toBe("Mandarin");

    const dropJson = JSON.stringify({
      v: 1,
      kind: "aesa-wire-drop",
      room: "lab-test-1",
      headCid: "baguqeera-mandarin",
      mintCount: 1,
      wiresHex: ["04010203"],
      baseLabels: storeA.getAllBaseLabels(),
    });
    const parsed = parseSwarmDeadDrop(dropJson);
    expect(parsed?.baseLabels).toEqual({ "00101:00110/01:10": "Mandarin" });

    const storeB = new BrowserWitnessDagStore();
    await storeB.init();
    await storeB.mergeBaseLabels(parsed?.baseLabels);
    expect(storeB.getBaseLabelForPath("00101:00110/01:10")).toBe("Mandarin");

    // Reset clears blocks, heads, and baseLabels cleanly
    await storeB.resetAll();
    expect(storeB.getActiveHeadCid()).toBeNull();
    expect(storeB.getBaseLabelForPath("00101:00110/01:10")).toBeUndefined();
  });

  it("allocates distinct unoccupied primitive minibrots for new custom base labels", () => {
    const hira = allocateNamedBaseMinibrot({ label: "Hiragana" });
    expect(hira.found).toBe(true);
    const hiraKey = `${hira.B0}:${hira.B1}`;

    // Calling again with Hiragana occupied must skip it and pick a distinct minibrot
    const mand = allocateNamedBaseMinibrot({
      label: "Mandarin",
      occupiedStepKeys: [hiraKey],
    });
    expect(mand.found).toBe(true);
    expect(`${mand.B0}:${mand.B1}`).not.toBe(hiraKey);

    // Same label with same occupied set is deterministic
    const mand2 = allocateNamedBaseMinibrot({
      label: "Mandarin",
      occupiedStepKeys: [hiraKey],
    });
    expect(`${mand2.B0}:${mand2.B1}`).toBe(`${mand.B0}:${mand.B1}`);
  });
});
