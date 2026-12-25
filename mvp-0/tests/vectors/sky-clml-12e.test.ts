import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DOMParser } from '@xmldom/xmldom';
import { computeDagJsonCid as cid } from '../../chronoscope/observer.ts';
import { packet, request, type Book } from '../../chronoscope/witness.ts';
// @ts-expect-error Plain browser JS, also called from the Node worker.
import { clmlText, fromManifest } from '../../view/sky-clml.js';

const target = { subject:'ukpga/1998/46#section-57-2', version:'2011-04-22', evidenceClass:'published_provision_text' } as const;
const at = '2026-12-25T01:00:00Z';
const host = 'http://www.legislation.gov.uk';
const section = `${host}/ukpga/1998/46/section/57`;
const source = `${section.replace('http:', 'https:')}/${target.version}/data.xml`;
const xml = `<Legislation xmlns="${host}/namespaces/legislation" IdURI="${host}/id/ukpga/1998/46">
  <dc:identifier xmlns:dc="http://purl.org/dc/elements/1.1/">${section}/${target.version}</dc:identifier>
  <Body><P1 id="section-57" DocumentURI="${section}/${target.version}">
  <P2 id="section-57-2" DocumentURI="${section}/2/${target.version}"><Text>with E<Substitution>U</Substitution> law<Footnote>annotation</Footnote></Text></P2>
  </P1></Body></Legislation>`;
const parser = new DOMParser({ onError(_level, message) { throw Error(message); } });
const extract = (raw: string) => clmlText(target, source, raw, parser);

describe('12E.5 CLML verification boundary', () => {
  it('requires a complete, unambiguous running provision, including in a Blink-style partial DOM', () => {
    expect(extract(xml)).toBe('with EU law');
    for (const bad of [xml.slice(0, -15), xml.replace('with', '&unknown;'),
      xml.replace('<Body>', '<Body><parsererror xmlns="http://www.mozilla.org/newlayout/xml/parsererror.xml"/>'),
      xml.replace('<Body>', '<Body Status="Prospective">'), xml.replace('<P2 ', '<P2 Match="false" '),
      xml.replace('<Text>', '<Text Status="Prospective">'), xml.replace('law', '<Repeal>law</Repeal>'),
      xml.replace('law', '<BlockAmendment>law</BlockAmendment>'), xml.replace('<Text>', '<Text id="section-57-2">'),
      xml.replace('/2/2011', '/2/2012'), xml.replace('id="section-57"', 'id="section-58"'),
      xml.replaceAll('P2', 'P3'), xml.replace('/id/ukpga/1998/46','/id/ukpga/1998/47'),
      xml.replace('<Text>', '<Commentary><Text>').replace('</Text>', '</Text></Commentary>')]) expect(() => extract(bad)).toThrow();
  });
  it('imports eligible parent and leaf anchors and reports unsupported parents without losing the leaf', async () => {
    const skipped: string[] = [];
    async function load(raw: string): Promise<Book> {
      const file = new File([raw], 's.xml');
      const sources = [{ path:'sources/s.xml', sourceUrl:source, retrievedAt:at, xmlIds:['section-57', 'section-57-2'],
        evidenceClasses:[target.evidenceClass], byteCount:file.size, sha256:createHash('sha256').update(raw).digest('hex') }];
      return fromManifest([new File([JSON.stringify({ sources })], 'manifest.json'), file], (s: string) => skipped.push(s), parser);
    }
    const both = await load(xml);
    expect(both.entries).toHaveLength(2);
    expect(Object.keys(both.blocks)).toHaveLength(1);
    const leaf = await load(xml.replace('</P1>', '<Text><Repeal>old</Repeal></Text></P1>'));
    expect(leaf.entries).toHaveLength(1);
    expect(leaf.entries[0]?.record).toMatchObject({ target });
    expect(skipped).toEqual([expect.stringContaining('#section-57 @ 2011-04-22')]);
  });
  it('refuses malformed and misdated CLI observations but permits clearly labelled counterexamples', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sky-clml-'));
    const path = join(dir, 'input.xml');
    const input = JSON.stringify(packet(request(target, cid('root'), cid('question'))));
    function send(raw: string, kind = 'observation') {
      writeFileSync(path, raw);
      return spawnSync(process.execPath, ['scripts/sky-return.mjs',path,source,at,kind], { input, encoding:'utf8' });
    }
    try {
      expect(send(xml).status).toBe(0);
      for (const raw of ['plain text', xml.slice(0,-15), xml.replace('/2/2011','/2/2012')]) {
        const result = send(raw);
        expect(result.status).toBe(1);
        expect(result.stdout).toBe('');
      }
      const comment = send('plain text', 'counterexample');
      expect(comment.status).toBe(0);
      expect(comment.stderr).toContain('hash only');
    } finally { rmSync(dir, { recursive:true, force:true }); }
  });
});
