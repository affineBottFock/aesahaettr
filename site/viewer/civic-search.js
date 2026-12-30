// Optional UK index. Keep query syntax, transport compatibility and the mapping
// from atlas rows to ordinary reader references out of the shared palette.
import { backend } from './backend.js';
import { civicDocument } from './civic-document.js';

export async function loadCivicIndex() {
  const param = new URLSearchParams(window.location.search).get('atlas');
  if (backend.isWorker && (param === 'off' || param === 'none')) return null;
  const url = backend.isWorker && (param || window.__AESA_CONFIG__?.defaultAtlasUrl);
  const status = await (url ? backend.civicLoadAtlas(url) : backend.civicStatus());
  return status?.available ? { ...civicIndex, refreshFrame: Boolean(url) } : null;
}

function titleMatch({ act, matchedTerms }) {
  const detail = ['UK title index', act.year, matchedTerms?.length && `matched ${matchedTerms.join(', ')}`,
    act.status, act.extent, act.citationCount && `${act.citationCount} citations`, act.sliceId && `shard ${act.sliceId}`];
  return { kind: 'document', ref: civicDocument(act.idPath, act.title), title: act.title,
    group: `titles:${act.type ?? ''}`, identifier: act.idPath, detail: detail.filter(Boolean).join(' · '),
    badge: act.bundleCid ? `${act.sectionCount} clauses` : 'pdf-only', tone: act.bundleCid ? 'ok' : 'muted' };
}

function clauseMatch({ doc, score, snippet }) {
  return { kind: 'document', ref: civicDocument(doc.actIdPath, doc.actTitle), target: doc.canonicalUri,
    title: `${doc.actTitle} — §${doc.sectionNumber ?? ''} ${doc.sectionTitle ?? ''}`.trim(),
    group: `clauses:${doc.actIdPath.split('/')[0]}`, identifier: doc.canonicalUri,
    badge: Number.isFinite(score) ? `Clause · BM25 ${score}` : 'Clause', tone: 'cyan', snippet };
}

async function search({ q, mode, year, deeper, current }) {
  const params = { q, mode, ...(year ? { yearMin: Number(year), yearMax: Number(year) } : {}) };
  const coverage = [];
  let titles, clauses, requestedTitles;
  if (deeper) {
    // Only explicit Search more can hydrate new indexes. Keep direct hits for
    // older viewer servers without the mounted-only endpoint.
    const type = (q.match(/\btype:([a-z]+)\b/i) ?? q.match(/^([a-z]{2,6})\//i))?.[1].toLowerCase();
    const text = q.replace(/\b(?:type:[a-z]+|year:\d{4}(?:\.\.\d{4})?)\b/gi, ' ').trim();
    requestedTitles = mode === 'acts' || !text;
    const limit = backend.isWorker ? 1 : 35;
    try {
      if (requestedTitles) titles = await backend.civicSearch({ ...params, limit });
      else clauses = await backend.civicFulltext({ q: text, type, year: year || q.match(/\byear:(\d{4})\b/i)?.[1], limit });
    } catch { coverage.push('Additional UK material unavailable'); }
    if (!current()) return;
  }
  let res;
  try {
    res = await backend.civicSearchMounted(params);
  } catch (err) {
    if (!current()) return;
    if (backend.isWorker || err.status !== 404) throw err;
    if (!deeper) return { hits: [], coverage, status: 'Older viewer server. Use Search more for UK results or restart npm run view for live search.' };
    if (mode === 'all' && !requestedTitles) {
      try { titles = await backend.civicSearch({ ...params, limit: 35 }); }
      catch { coverage.push('UK title lookup failed'); }
    }
    if (!titles && !clauses) throw err;
    const range = q.match(/\byear:(\d{4})(?:\.\.(\d{4}))?\b/i);
    const from = Number(year || range?.[1] || 0), to = Number(year || range?.[2] || range?.[1] || 9999);
    res = {
      acts: mode === 'fulltext' ? [] : titles?.hits ?? [],
      sections: (clauses?.hits ?? []).filter(({ doc }) => !year && !range ||
        (doc.year >= Math.min(from, to) && doc.year <= Math.max(from, to))),
      searchedCorpora: titles?.searchedCorpora ?? [], searchedSlices: clauses?.searchedSlices ?? [],
    };
    coverage.push('Direct results only · Restart npm run view for live UK search');
  }
  if (mode !== 'fulltext') coverage.push(`UK titles: ${res.searchedCorpora.join(', ') || 'none loaded'}`);
  if (mode !== 'acts') coverage.push(`UK text: ${res.searchedSlices.length} indexed slices`);
  if (res.failedCorpora?.length) coverage.push(`Unavailable: ${res.failedCorpora.join(', ')}`);
  return { coverage, hits: [...res.acts.map(titleMatch), ...res.sections.map(clauseMatch)] };
}

function hoverScope({ mint, portal }) {
  const id = mint?.civicIdPath;
  const labels = portal?.childSpecs?.map(s => String(s.label || '').trim());
  if (!id && labels?.[0] !== 'uk') return null;
  const parts = id ? id.split('/') : labels.slice(1);
  const type = parts[0] || undefined;
  const year = id ? parts[1] : parts[2];
  const decade = !id && /^\d{4}s$/.test(parts[1]) ? Number(parts[1].slice(0, 4)) : undefined;
  const exact = /^\d{4}$/.test(year) ? Number(year) : undefined;
  const label = id || labels.join(' → ');
  return {
    key: `index:${label}`, label, placeholder: `Search ${id ? year || id : labels.at(-1)}…`,
    async search(q) {
      const res = await backend.civicSearchMounted({ q, mode: 'acts', limit: 8, xmlOnly: true,
        type, yearMin: exact ?? decade, yearMax: exact ?? (decade == null ? undefined : decade + 9) });
      if (!res.searchedCorpora.length) return { hits: [], status: 'No loaded title index here. Use Search more in the palette.' };
      return { hits: res.acts.sort((a, b) => b.score - a.score).slice(0, 8).map(titleMatch) };
    },
  };
}

const civicIndex = {
  label: 'UK legislation', search, hoverScope,
  modes: [
    { value: 'acts', label: 'UK titles', placeholder: 'UK title, year:2020..2026 or ukpga/1998/42…',
      year: true, allowEmpty: true, delay: 60, hint: 'Use type:uksi or an ID with Search more to load a title index' },
    { value: 'fulltext', label: 'UK clauses', placeholder: 'Search UK clauses…', year: true },
  ],
  hint: 'Search more may load UK indexes or selected slices',
  moreTitle: 'Load additional UK indexes or selected text slices',
  unavailable: 'UK search unavailable',
};
