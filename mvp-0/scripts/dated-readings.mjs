// Optional Node-only supplement. Never import the private witness package or a
// DOM implementation on the dependency-free CAR replay path.
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { DOMParser } from '@xmldom/xmldom';
import { clmlText } from '../view/sky-clml.js';
import { pairedDates, sectionSource } from '../civic/acquisition.ts';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const parser = new DOMParser({ onError(_level, message) { throw Error(message); } });
const MAX_SOURCE_BYTES = 1024 * 1024;
function bounded(path) {
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > MAX_SOURCE_BYTES) throw Error('Expected a regular file up to 1 MiB');
  return readFileSync(path);
}

// Read only selected records. The caller must still check the raw CLML against
// the requested anchor and edition; manifest labels alone never suffice.
export function pinnedReadings(path, pin) {
  const manifest = bounded(path);
  if (digest(manifest) !== pin) throw Error('Witness manifest does not match the caller pin');
  const { sources } = JSON.parse(manifest);
  if (!Array.isArray(sources) || sources.length > 1024) throw Error('Invalid witness manifest');
  const base = realpathSync(dirname(path));
  return ({ subject, version }) => {
    const sourceUrl = sectionSource(subject, version);
    const row = { subject, version, sourceUrl };
    const matches = sources.filter(s => s.sourceUrl === sourceUrl);
    if (!matches.length) return { ...row, status:'pending', reason:'not_in_manifest' };
    const s = matches[0];
    if (matches.length !== 1 || !/^sources\/[a-zA-Z0-9_-]+\.xml(?:\.gz)?$/.test(s.path) ||
        !Array.isArray(s.xmlIds) || !s.xmlIds.includes(subject.split('#')[1]) || s.mediaType !== 'application/xml' ||
        !Array.isArray(s.evidenceClasses) || !s.evidenceClasses.includes('published_provision_text') ||
        typeof s.retrievedAt !== 'string' || !Number.isFinite(Date.parse(s.retrievedAt)))
      throw Error(`Invalid or ambiguous dated record for ${subject} @ ${version}`);
    Object.assign(row, { retrievedAt:s.retrievedAt, sha256:s.sha256, byteCount:s.byteCount });
    let bytes;
    try {
      const file = realpathSync(join(base, s.path));
      if (relative(base, file).split(sep).includes('..')) throw Error('Source outside witness directory');
      bytes = bounded(file);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      return { ...row, status:'pending', reason:'missing_source' };
    }
    if (s.path.endsWith('.gz')) bytes = gunzipSync(bytes, { maxOutputLength: MAX_SOURCE_BYTES });
    if (bytes.length !== s.byteCount || digest(bytes) !== s.sha256) throw Error(`Source mismatch for ${subject} @ ${version}`);
    return { ...row, raw:new TextDecoder('utf-8', { fatal:true, ignoreBOM:true }).decode(bytes) };
  };
}

export function datedReadings(report, path, pin) {
  const operations = report.discrepancyChecks[0]?.operations;
  if (!report.inquiryBinding.checked || !report.inquiryBinding.matched || !report.allProvisionsVerified ||
      !report.allExactQuotesVerified || !report.allDiscrepanciesReproduced || report.inquiryOutcome !== 'discrepancy_found' ||
      operations?.length !== 2) throw Error('Dated replay requires the original inquiry and two verified operations');
  const lookup = pinnedReadings(path, pin);
  const rows = operations.flatMap(({ target: subject }) => pairedDates.map(version => {
    const { raw, ...row } = lookup({ subject, version });
    if (raw === undefined) return row;
    const text = clmlText({ subject, version }, row.sourceUrl, raw, parser);
    return { ...row, status:'observed', evidenceClass:'published_provision_text', text,
      textSha256:digest(text), omissionMarkerOnly:/^(?:\.\s*){3,}$/.test(text) };
  }));
  return { recipe:'clml-running-text-v1', packageCid:report.packageCid, manifestSha256:pin,
    complete:rows.every(row => row.status === 'observed'), rows };
}
