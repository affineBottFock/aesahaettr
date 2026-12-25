// Optional Node-only supplement. Never import the private witness package or a
// DOM implementation on the dependency-free CAR replay path.
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { DOMParser } from '@xmldom/xmldom';
import { clmlText } from '../view/sky-clml.js';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const dates = ['2011-04-21', '2011-04-22', '2020-12-30', '2020-12-31'];
const parser = new DOMParser({ onError(_level, message) { throw Error(message); } });
function bounded(path) {
  const stat = statSync(path);
  if (!stat.isFile() || stat.size > 1024 * 1024) throw Error('Expected a regular file up to 1 MiB');
  return readFileSync(path);
}

export function datedReadings(report, path, pin) {
  const operations = report.discrepancyChecks[0]?.operations;
  if (!report.inquiryBinding.checked || !report.inquiryBinding.matched || !report.allProvisionsVerified ||
      !report.allExactQuotesVerified || !report.allDiscrepanciesReproduced || report.inquiryOutcome !== 'discrepancy_found' ||
      operations?.length !== 2) throw Error('Dated replay requires the original inquiry and two verified operations');
  const manifest = bounded(path);
  if (digest(manifest) !== pin) throw Error('Witness manifest does not match the caller pin');
  const { sources } = JSON.parse(manifest);
  if (!Array.isArray(sources) || sources.length > 1024) throw Error('Invalid witness manifest');
  const rows = [];
  for (const { target: subject } of operations) {
    const [act, local] = subject.split('#');
    for (const version of dates) {
      const sourceUrl = `https://www.legislation.gov.uk/${act}/section/${local.split('-')[1]}/${version}/data.xml`;
      const matches = sources.filter(s => s.sourceUrl === sourceUrl);
      const row = { subject, version, sourceUrl };
      rows.push(row);
      if (!matches.length) { row.status = 'pending'; row.reason = 'not_in_manifest'; continue; }
      const s = matches[0];
      if (matches.length !== 1 || !/^sources\/[a-zA-Z0-9_-]+\.xml$/.test(s.path) ||
          !Array.isArray(s.xmlIds) || !s.xmlIds.includes(local) || s.mediaType !== 'application/xml' ||
          !Array.isArray(s.evidenceClasses) || !s.evidenceClasses.includes('published_provision_text') ||
          typeof s.retrievedAt !== 'string' || !Number.isFinite(Date.parse(s.retrievedAt)))
        throw Error(`Invalid or ambiguous dated record for ${subject} @ ${version}`);
      Object.assign(row, { retrievedAt:s.retrievedAt, sha256:s.sha256, byteCount:s.byteCount });
      let bytes;
      try {
        const base = realpathSync(dirname(path));
        const file = realpathSync(join(base, s.path));
        if (relative(base, file).split(sep).includes('..')) throw Error('Source outside witness directory');
        bytes = bounded(file);
      }
      catch (err) {
        if (err.code !== 'ENOENT') throw err;
        row.status = 'pending'; row.reason = 'missing_source'; continue;
      }
      if (bytes.length !== s.byteCount || digest(bytes) !== s.sha256) throw Error(`Source mismatch for ${subject} @ ${version}`);
      const raw = new TextDecoder('utf-8', { fatal:true, ignoreBOM:true }).decode(bytes);
      const text = clmlText({ subject, version }, sourceUrl, raw, parser);
      Object.assign(row, { status:'observed', evidenceClass:'published_provision_text', text,
        textSha256:digest(text), omissionMarkerOnly:/^(?:\.\s*){3,}$/.test(text) });
    }
  }
  return { recipe:'clml-running-text-v1', packageCid:report.packageCid, manifestSha256:pin,
    complete:rows.every(row => row.status === 'observed'), rows };
}
