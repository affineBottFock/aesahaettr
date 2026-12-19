/** Offline inclusion check for one exported civic receipt. No atlas or publisher trust implied. */
import { bytesFromWord } from "../core/codec/index.ts";
import { deserializeMint, verifyMintGroove } from "../core/record/index.ts";
import { ROOT_TIMELINE } from "../core/time/index.ts";
import { decodeCarV1 } from "../storage/car.ts";
import { CODEC_DAG_JSON, CODEC_RAW } from "../storage/cid-codec.ts";
import { SNAPSHOT_SCHEMA_VERSION, type WitnessSnapshot } from "../storage/dag.ts";
import { decodeMediaLeafPointer } from "../storage/media-pointer.ts";
import { resolveActVersion, resolveSection, type CivicVariant } from "./versions.ts";

export function verifySectionReceiptCar(
  bytes: Uint8Array,
  expected: { rootSnapshotCid: string; canonicalUri: string; variant: CivicVariant },
) {
  const { rootSnapshotCid, canonicalUri, variant } = expected;
  const { roots, blocks } = decodeCarV1(bytes, { verifyHashes: true, maxBlocks: 6 });
  if (roots.length !== 1 || roots[0] !== rootSnapshotCid) throw new Error("Expected slice root mismatch");
  const byCid = new Map(blocks.map((b) => [b.cid, b]));
  const lookup = (cid: string) => {
    const block = byCid.get(cid);
    return block?.codec === CODEC_DAG_JSON ? block.bytes : null;
  };
  const raw = lookup(rootSnapshotCid);
  if (!raw) throw new Error("Missing slice snapshot");
  const snapshot = JSON.parse(new TextDecoder().decode(raw)) as WitnessSnapshot;
  if (snapshot.version !== SNAPSHOT_SCHEMA_VERSION || !Array.isArray(snapshot.mintCIDs)) {
    throw new Error("Invalid slice snapshot");
  }

  // Find the member pointer, not just any valid bundle in the CAR. An optional
  // human-readable anchor is another member mint but does not point to a bundle.
  const pointers: { actMintCid: string; revisedCid: string }[] = [];
  for (const block of blocks) {
    if (block.codec !== CODEC_RAW) continue;
    if (!snapshot.mintCIDs.includes(block.cid)) throw new Error("Mint is not a member of this snapshot");
    const mint = deserializeMint(block.bytes);
    if (!verifyMintGroove(mint, { timeline: ROOT_TIMELINE }).consistent) throw new Error("Invalid mint groove");
    if (mint.place.kind === "center") throw new Error("Expected a leaf mint");
    const pointer = decodeMediaLeafPointer(bytesFromWord(mint.place.modelWord));
    if (pointer) pointers.push({ actMintCid: block.cid, revisedCid: pointer.manifestCid });
  }
  if (pointers.length !== 1) throw new Error("Expected one Act pointer mint");
  const { actMintCid, revisedCid } = pointers[0]!;
  const idPath = canonicalUri.split("#")[0]!;
  const version = resolveActVersion(lookup, idPath, revisedCid, variant);
  if (!version) throw new Error(`No ${variant} bundle for ${idPath}`);
  const section = resolveSection(lookup, version.bundle, canonicalUri);
  if (!section) throw new Error(`No ${variant} section ${canonicalUri}`);
  const linked = new Set([rootSnapshotCid, revisedCid, version.bundleCid, section.sectionBlockCid]);
  if (byCid.size !== blocks.length || blocks.some((b) => b.codec === CODEC_DAG_JSON && !linked.has(b.cid))) {
    throw new Error("Duplicate or unrelated receipt blocks");
  }
  return {
    inclusionVerified: true, rootSnapshotCid, actMintCid, canonicalUri, variant,
    bundleCid: version.bundleCid, ...section,
  };
}
