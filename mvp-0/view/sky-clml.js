import { sha256Sync } from '../storage/cid-codec.ts';
import { add, emptyBook, returned } from '../chronoscope/witness.ts';

const ns = 'http://www.legislation.gov.uk/namespaces/legislation';
const host = 'http://www.legislation.gov.uk';
const skip = new Set(['CommentaryRef','Commentary','Commentaries','Footnote','Footnotes','ExplanatoryNotes']);

// Narrow recipe: a single running provision in a dated or enacted UK section XML.
// No current edition alias, commentary fallback or search for an expected answer.
function checkRunning(node) {
  if (node.localName === 'BlockAmendment' || node.localName === 'Repeal' ||
      node.getAttribute('Status') === 'Prospective' || node.getAttribute('Match') === 'false')
    throw Error(`Unsupported running text at ${node.getAttribute('id') || node.localName}`);
}

export function clmlText({ subject, version }, source, raw, parser = new DOMParser()) {
  const parts = /^(ukpga\/\d{4}\/\d+)#(section-(\d+[a-zA-Z]*)(?:-[a-zA-Z0-9]+)*)$/.exec(subject);
  if (!parts || (version !== 'enacted' && (!/^\d{4}-\d\d-\d\d$/.test(version) || new Date(version).toISOString().slice(0,10) !== version)))
    throw Error('Expected a UK section ID and a date or enacted');
  const [, act, id, section] = parts;
  const path = `/${act}/section/${section}/${version}`;
  if (source !== `https://www.legislation.gov.uk${path}/data.xml` || /<!DOCTYPE|<!ENTITY/i.test(raw)) throw Error('Wrong CLML source or unsupported DTD');
  const doc = parser.parseFromString(raw, 'application/xml');
  // Blink can retain the valid-looking root and insert an error *below* it.
  if (!doc?.documentElement || doc.getElementsByTagNameNS('*', 'parsererror').length) throw Error('Malformed CLML XML');
  const root = doc.documentElement;
  const ids = Array.from(doc.getElementsByTagNameNS('http://purl.org/dc/elements/1.1/', 'identifier'));
  const nodes = Array.from(doc.getElementsByTagName('*')).filter(n => n.getAttribute('id') === id);
  const node = nodes[0];
  if (root.namespaceURI !== ns || root.localName !== 'Legislation' || root.getAttribute('IdURI') !== `${host}/id/${act}` ||
      ids.length !== 1 || ids[0].textContent !== host + path || nodes.length !== 1 || node.namespaceURI !== ns ||
      !/^P[1-9]$/.test(node.localName) || node.getAttribute('DocumentURI') !== `${host}/${act}/${id.replaceAll('-', '/')}/${version}`)
    throw Error(`Missing, ambiguous or misdated XML provision: ${subject} @ ${version}`);
  let body = false;
  const segments = id.split('-');
  let depth = segments.length - 1;
  for (let parent = node; parent?.nodeType === 1; parent = parent.parentNode) {
    checkRunning(parent);
    if (skip.has(parent.localName)) throw Error('Not running provision text');
    if (/^P[1-9]$/.test(parent.localName)) {
      const anchor = segments.slice(0, depth + 1).join('-');
      if (parent.namespaceURI !== ns || parent.localName !== `P${depth}` || parent.getAttribute('id') !== anchor ||
          parent.getAttribute('DocumentURI') !== `${host}/${act}/${anchor.replaceAll('-', '/')}/${version}`)
        throw Error('Inconsistent CLML provision ancestry');
      depth--;
    }
    if (parent.namespaceURI === ns && parent.localName === 'Body') body = true;
  }
  if (!body || depth !== 0) throw Error('Not a complete provision path in the body');
  for (const child of Array.from(node.getElementsByTagName('*'))) {
    if (skip.has(child.localName)) child.parentNode.removeChild(child);
  }
  for (const child of Array.from(node.getElementsByTagName('*'))) checkRunning(child);
  const text = Array.from(node.getElementsByTagNameNS(ns, 'Text')).map(n => n.textContent).join(' ').replace(/\s+/g, ' ').trim();
  if (!text) throw Error('No running text at the selected provision');
  return text;
}

export async function readUtf8(file) {
  if (file.size > 1024 * 1024) throw Error('Choose a UTF-8 source up to 1 MiB');
  return new TextDecoder('utf-8', { fatal:true, ignoreBOM:true }).decode(await file.arrayBuffer());
}

// Import just the selected fixed snapshots, not the investigator's prose, headers,
// current aliases or precomputed extracts. File paths from the manifest are inert.
export async function fromManifest(files, onSkipped, parser) {
  const manifest = files.find(f => f.name === 'manifest.json');
  if (!manifest || files.length < 2 || files.length > 33 || new Set(files.map(f => f.name)).size !== files.length)
    throw Error('Select manifest.json and 1–32 distinct dated or enacted section XML files');
  const { sources } = JSON.parse(await readUtf8(manifest));
  if (!Array.isArray(sources) || sources.length > 1024) throw Error('Invalid source manifest');
  let book = emptyBook();
  for (const file of files) {
    if (file === manifest) continue;
    const matches = sources.filter(s => s.path === `sources/${file.name}`);
    const s = matches[0];
    const url = /^https:\/\/www\.legislation\.gov\.uk\/(ukpga\/\d{4}\/\d+)\/section\/(\w+)\/(enacted|\d{4}-\d\d-\d\d)\/data.xml$/.exec(s?.sourceUrl);
    if (!url || matches.length !== 1 || !Array.isArray(s.xmlIds) || !Array.isArray(s.evidenceClasses) || !s.evidenceClasses.includes('published_provision_text'))
      throw Error(`Not a fixed provision snapshot: ${file.name}`);
    const raw = await readUtf8(file);
    const hash = Array.from(sha256Sync(new TextEncoder().encode(raw)), b => b.toString(16).padStart(2,'0')).join('');
    if (s.byteCount !== file.size || hash !== s.sha256) throw Error(`Manifest mismatch: ${file.name}`);
    const prefix = `section-${url[2]}`;
    const anchors = [...new Set(s.xmlIds.filter(id => typeof id === 'string' && (id === prefix || id.startsWith(prefix + '-'))))];
    if (!anchors.length || anchors.length + book.entries.length > 128) throw Error('Missing or excessive provision anchors');
    for (const id of anchors) {
      const target = { subject:`${url[1]}#${id}`, version:url[3], evidenceClass:'published_provision_text' };
      // An unsupported sibling can disqualify a whole section, not its valid
      // subsection. Never discard the broader anchor without a visible reason.
      if (anchors.some(other => other.startsWith(id + '-'))) {
        try { clmlText(target, s.sourceUrl, raw, parser); }
        catch (error) {
          if (!onSkipped) throw error;
          onSkipped(`${target.subject} @ ${target.version}: ${error.message}`);
          continue;
        }
      }
      book = add(book, returned(target, s.sourceUrl, s.retrievedAt, raw), raw);
    }
  }
  return book;
}
