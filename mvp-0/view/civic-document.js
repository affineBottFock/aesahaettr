// UK data adapter. The HUD receives the same ordered text and optional actions as
// any other document. A document's source ID is independent of its route in the sky.
import { backend, prefetchCivicAct, readCivicAct } from './backend.js';

const sectionCache = new Map();
async function readSection(ref, entry, bundle) {
  const cid = ref.sectionBlockCid;
  if (!sectionCache.has(cid)) {
    const request = backend.civicSection({ cid, sliceId: entry.sliceId }).then(res => res.section);
    sectionCache.set(cid, request);
    request.catch(() => sectionCache.delete(cid));
  }
  const section = await sectionCache.get(cid);
  return {
    markdown: section.markdown,
    citations: section.directCitations,
    notes: (section.commentaryRefs ?? []).slice(0, 6).map(id => bundle.commentaries?.[id]).filter(Boolean),
  };
}

function links(edges, direction) {
  const unique = new Map();
  for (const edge of edges ?? []) {
    const id = edge[`${direction}IdPath`];
    if (!unique.has(id)) unique.set(id, { id, title: edge[`${direction}Title`] || (direction === 'target' ? 'External / other corpus' : id) });
  }
  return [...unique.values()];
}

export function civicDocument(id, title) {
  return {
    id: `uk:${id}`, collection: 'uk', label: id, title, badge: '⚖ UK STATUTE', action: 'Open in Law Reader ↗',
    prefetch: () => prefetchCivicAct(id),
    // Preserve the existing sky event for listeners outside the reader.
    openEvent: () => new CustomEvent('aesa:open-civic-act', { detail: { idPath: id } }),
    progressEvent: 'aesa:civic-progress',
    loading: `Fetching shard & verifying IPLD blocks for ${id}…`,
    load: async () => {
      const { entry: e, bundle, graph = {}, yearBaseSpecs } = await readCivicAct(id);
      const outbound = links(graph.outbound, 'target');
      const inbound = links(graph.inbound, 'source');
      const enacted = e.enactmentDate || String(e.year);
      return {
        title: e.title, search: true,
        edition: bundle && (e.bundleCid || e.rawXmlSha256) ? `uk:${e.idPath}:${e.bundleCid || e.rawXmlSha256}` : undefined,
        pinTitle: 'Fly to Act in #camSphere & pin Layer-0 mints',
        syncTitle: 'Automatically fly #camSphere to the Act currently being read (on by default)',
        popoutHint: 'Open clean statute document in external tab',
        meta: `${e.idPath} · ${e.year} · ${e.status}${e.extent ? ` · ${e.extent}` : ''} · ${e.sectionCount} clauses`,
        contentLabel: 'Statute Clauses', unit: 'clauses', introduction: bundle?.longTitle,
        outlinePlaceholder: 'Filter sections (§, title)…', emptyOutline: 'No XML clauses',
        emptyMessage: `(${id}) is catalogued as a historical PDF-only shell on legislation.gov.uk (no CLML XML available).`,
        source: { url: e.sourceUrl, label: 'legislation.gov.uk', action: 'Open official record on legislation.gov.uk' },
        sections: (bundle?.sections ?? []).map(ref => {
          const number = ref.number || ref.localId;
          const schedule = ref.kind === 'schedule';
          return {
            id: ref.canonicalUri, group: ref.partTitle, title: ref.title || '',
            outlineTitle: ref.title || ref.localId, shortLabel: `${schedule ? 'Sch ' : '§'}${number}`,
            label: `${schedule ? 'Schedule' : 'Section'} ${number}`, cid: ref.sectionBlockCid,
            cached: () => sectionCache.has(ref.sectionBlockCid),
            read: () => readSection(ref, e, bundle),
          };
        }),
        inlineMarkers: /\[(F|C|I|X|E|M|P)\d+\]/g,
        receipt: uri => backend.civicReceipt(uri),
        pin: e.actMintCid ? () => backend.civicPinAct(e.idPath) : null,
        location: { id: e.idPath, baseSpecs: yearBaseSpecs },
        related: civicDocument,
        provenanceLabel: 'Cryptographic Provenance',
        provenance: [
          ['ID Path', e.idPath], ['Shard', e.sliceId], ['Raw XML SHA-256', e.rawXmlSha256, true],
          ['Layer-0 Mint CID', e.actMintCid, true], ['Bundle CID', e.bundleCid, true], ['Enacted', enacted],
        ],
        relationsLabel: 'Worldlines & Citations',
        relations: [
          { title: `Cites / Amends (${graph.outboundCount ?? outbound.length} edges · ${outbound.length} acts)`, items: outbound, arrow: '→', empty: 'None recorded' },
          { title: `Cited / Amended By (${graph.inboundCount ?? inbound.length} edges · ${inbound.length} acts)`, items: inbound, arrow: '←', empty: 'None recorded in current atlas' },
        ],
        popoutTitle: 'Verified Statute',
        popoutMeta: `${e.idPath} · Enacted ${enacted} · ${bundle?.sections?.length || 0} sections · Raw XML SHA-256: ${e.rawXmlSha256 || '—'}`,
      };
    },
  };
}

// Existing atlas packets predate structured documents. Keep the compatibility
// mapping here rather than dispatching on a dataset name at each entry point.
export function documentForMint(mint) {
  if (typeof mint?.structuredDocument?.load === 'function') return mint.structuredDocument;
  return mint?.civicIdPath ? civicDocument(mint.civicIdPath, mint.civicTitle || mint.label) : null;
}
