/** Resolve a version by its committed links, never by a status label or guessed date. */
import { CIVIC_BLOCK_TYPES, type CivicActBundleBlock, type CivicSectionBlock } from "./atlas-types.ts";

export type CivicVariant = "revised" | "enacted";
type Lookup = (cid: string) => Uint8Array | null;

function jsonBlock(lookup: Lookup, cid: string) {
  const bytes = lookup(cid);
  if (!bytes) throw new Error(`Missing linked civic block ${cid}`);
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

export function resolveActVersion(lookup: Lookup, idPath: string, revisedCid: string, variant: CivicVariant) {
  function readBundle(cid: string): CivicActBundleBlock {
    const bundle = jsonBlock(lookup, cid) as CivicActBundleBlock;
    if (bundle.type !== CIVIC_BLOCK_TYPES.ACT_BUNDLE || bundle.idPath !== idPath || !Array.isArray(bundle.sections)) {
      throw new Error(`Expected Act bundle for ${idPath} at ${cid}`);
    }
    return bundle;
  }
  const revised = readBundle(revisedCid);
  if (variant === "revised") return { variant, bundleCid: revisedCid, bundle: revised };
  if (variant !== "enacted") throw new Error(`Unknown civic variant ${variant}`);
  if (!revised.enactedBundleCid) return null;
  const bundleCid = revised.enactedBundleCid;
  return { variant, bundleCid, bundle: readBundle(bundleCid) };
}

export function resolveSection(lookup: Lookup, bundle: CivicActBundleBlock, canonicalUri: string) {
  const refs = bundle.sections.filter((s) => s.canonicalUri === canonicalUri);
  if (refs.length > 1) throw new Error(`Ambiguous section reference ${canonicalUri}`);
  const ref = refs[0];
  if (!ref) return null;
  const section = jsonBlock(lookup, ref.sectionBlockCid) as CivicSectionBlock;
  if (section.type !== CIVIC_BLOCK_TYPES.SECTION || section.actIdPath !== bundle.idPath ||
      section.canonicalUri !== canonicalUri || section.localId !== ref.localId ||
      `${bundle.idPath}#${ref.localId}` !== canonicalUri || typeof section.markdown !== "string") {
    throw new Error(`Expected section ${canonicalUri} at ${ref.sectionBlockCid}`);
  }
  return { section, sectionBlockCid: ref.sectionBlockCid };
}
