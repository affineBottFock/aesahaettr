import { describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { canonicalJson } from '../../storage/cid-codec.ts';
import { appendInquiry, exportInquiryCar, ingestSkyBatch, inquiryMessage, mergeInquiryMessage } from '../../view/sky-ingest.ts';
import { conversationTurns, createInquiryNote, passageFromSelection } from '../../view/sky-inquiry-record.ts';
import { approveDraft, externalPrompt, parseExternalDraft, prepareFollowUp, prepareJob, replayApproval, replayJob, reviewDraft, runWorker, type Destination } from '../../view/sky-job.ts';
import { SkyArchives } from '../../view/sky-archive.ts';

async function setup(destination: Destination = 'fixture') {
  const text = 'private prefix\r\n𝄞 water\r\nwater secret';
  const store = new Map<string, Uint8Array>();
  const io = { putBlock(id: string, bytes: Uint8Array) { store.set(id, bytes); }, async fetchUrl(): Promise<never> { throw Error('offline'); } };
  const files = [text, 'visible neighbour', 'private mark'].map((s, i) => ({ name:`hidden-${i}.txt`, bytes:new TextEncoder().encode(s) }));
  const base = await ingestSkyBatch({ files, urls:[] }, io);
  const archives = new SkyArchives(); archives.remember(base);
  const [a, b, c] = base.nodes.map(n => n.cid) as [string,string,string];
  const ask = createInquiryNote({ kind:'question', body:'What is present?', subjectCids:[a], consultedCids:[c], authorLabel:'Private human' });
  const batch = appendInquiry(base, ask);
  const slot = { sourceCid:a, startUtf16:text.lastIndexOf('water'), endUtf16:text.lastIndexOf('water') + 5 };
  const job = prepareJob(batch, base.rootCid!, ask.cid, [slot], destination);
  const result = { jobId:job.packet.jobId, draft:{ status:'answer' as const, answer:'Water.', citations:[{ slot:1, quote:'water' }] } };
  return { a,b,c,base,batch,job,result,slot,ask,text,io,baseCar:archives.export(base.rootCid!, id => store.get(id) ?? null) };
}

describe('12E explicit worker boundary', () => {
  it('discloses only numbered extracts; distinguishes two byte-identical occurrences locally', async () => {
    const { batch, job, ask, slot, text, a, b, c } = await setup();
    const payload = canonicalJson(job.packet.request);
    for (const hidden of [a,b,c,'hidden-','Private human','private','secret','neighbour',ask.cid]) expect(payload).not.toContain(hidden);
    expect(Buffer.byteLength(payload)).toBe(job.receipt.bytes);
    const first = { ...slot, startUtf16:text.indexOf('water'), endUtf16:text.indexOf('water')+5 };
    const other = prepareJob(batch, batch.rootCid!, ask.cid, [first], 'fixture');
    expect(other.packet.request).toEqual(job.packet.request);
    expect(other.packet.jobId).not.toBe(job.packet.jobId);
    const order = (reverse: boolean) => prepareJob(batch, batch.rootCid!, ask.cid, reverse ? [slot,first] : [first,slot], 'fixture');
    expect(order(true).packet.jobId).not.toBe(order(false).packet.jobId);
    const pointers = Object.fromEntries(Object.entries(batch.landings).map(([id, { wireHex, p }]) => [id, { wireHex, p }]));
    expect(replayJob({ ...batch, landings:pointers }, job.receipt, job.packet.jobId)).toEqual(job);
    for (const id of [batch.rootCid!, ask.cid, a]) {
      const landings = { ...pointers }; delete landings[id];
      expect(() => replayJob({ ...batch, landings }, job.receipt, job.packet.jobId)).toThrow(/mint/);
    }
    expect(() => replayJob(batch,{ ...job.receipt, template:2 }, job.packet.jobId)).toThrow(/mismatch/);
  });
  it('rejects missing, unsealed, oversized and split selections without dispatch', async () => {
    const { batch, ask, slot, text } = await setup();
    const prepare = (s = slot, root = batch.rootCid!, limit = 5000) => prepareJob(batch, root, ask.cid, [s], 'fixture', limit);
    expect(() => prepare(slot,'wrong')).toThrow(/collection/);
    expect(() => prepare({ ...slot, sourceCid:'missing' })).toThrow(/source/);
    expect(() => prepare({ ...slot, startUtf16:text.indexOf('𝄞')+1 })).toThrow(/passage/);
    expect(() => prepare(slot,batch.rootCid!,10)).toThrow(/limit/);
  });
  it('falls back to the complete extract rather than cutting a CRLF pair', async () => {
    const { batch, ask, a, text, result } = await setup();
    const startUtf16 = text.indexOf('water'), endUtf16 = text.lastIndexOf('water') + 5;
    const job = prepareJob(batch, batch.rootCid!, ask.cid, [{ sourceCid: a, startUtf16, endUtf16 }], 'fixture');
    for (const quote of ['water\r', '\nwater']) {
      const reply = reviewDraft(batch, job, { jobId: job.packet.jobId, draft: { ...result.draft, citations: [{ slot: 1, quote }] } });
      expect(reply.record.evidence).toEqual([`aesa:1:${a}:${startUtf16}:${endUtf16}`]);
    }
  });
  it('rejects stale or fabricated citations, even text elsewhere in the same source', async () => {
    const { batch, job, result } = await setup();
    expect(() => reviewDraft(batch, job, { ...result, jobId:'other' })).toThrow(/another/);
    for (const citations of [[], [{ slot:1, quote:'secret' }], [{ slot:2, quote:'water' }], [{ slot:1, quote:'' }]]) {
      expect(() => reviewDraft(batch,job,{ ...result, draft:{ ...result.draft, citations } })).toThrow();
    }
    expect(reviewDraft(batch,job,result).record.kind).toBe('reply');
    expect(batch.inquiryCids).toHaveLength(1);
  });
  it('preserves a sibling during review, deduplicates linked tabs and replays a self-contained CAR', async () => {
    const { batch, base, job, result, ask, a, baseCar, io } = await setup();
    const human = createInquiryNote({ ...ask.record, kind:'reply', inReplyToCid:ask.cid, body:'Human sibling' });
    const other = appendInquiry(batch,human);
    const packet = inquiryMessage(other);
    expect(JSON.stringify(packet)).not.toContain('private prefix');
    expect(() => mergeInquiryMessage(batch,{ ...packet, rootCid:'wrong' })).toThrow();
    expect(() => mergeInquiryMessage(batch,{ ...packet, notes:[{ cid:ask.cid, record:human.record }] })).toThrow();
    const current = mergeInquiryMessage(batch,packet);
    const approved = approveDraft(current,job,result);
    const merged = mergeInquiryMessage(other,inquiryMessage(approved.batch));
    expect(mergeInquiryMessage(merged,packet)).toBe(merged);
    expect(merged.inquiryCids).toEqual([ask.cid,human.cid,approved.receipt.replyCid].sort());
    const bytes = await exportInquiryCar(merged,baseCar);
    const restored = await ingestSkyBatch({ urls:[], files:[{ name:'offline.car',bytes }] },io);
    expect(restored.rootCid).toBe(base.rootCid);
    expect(restored.inquiryCids).toEqual(merged.inquiryCids);
    expect(restored.nodes.find(n => n.cid === approved.receipt.replyCid)?.record).toMatchObject({ consultedCids:[a] });
    expect(replayApproval(restored,JSON.parse(canonicalJson(approved.receipt)))).toEqual(job);
    const landings = { ...restored.landings };
    delete landings[approved.receipt.replyCid];
    expect(() => replayApproval({ ...restored, landings }, approved.receipt)).toThrow(/mint/);
    expect(() => replayApproval(current,approved.receipt)).toThrow(/reply/);
    expect(() => replayApproval(restored,{ ...approved.receipt, draft:{ ...result.draft, answer:'Changed' } })).toThrow(/reply/);
  });
  it('13B pins the second occurrence in a reply and carries only that selection to a new reader', async () => {
    const { batch, job, result, baseCar, io, ask } = await setup();
    const answer = 'Private context 𝄞\r\nwater then water.';
    const first = approveDraft(batch, job, { ...result, draft:{ ...result.draft, answer } });
    const sourceCid = first.receipt.replyCid;
    const normalized = answer.replace('\r\n','\n');
    const follow = (index: number) => prepareFollowUp(first.batch,
      { sourceCid, ...passageFromSelection(answer,index,index+5) }, 'Private name', 'Which word?', 'external');
    const earlier = follow(normalized.indexOf('water'));
    const next = follow(normalized.lastIndexOf('water'));
    expect(next.job.packet.request).toEqual(earlier.job.packet.request);
    expect(next.job.packet.jobId).not.toBe(earlier.job.packet.jobId);
    expect(next.job.question.consultedCids).toEqual([]);
    expect(next.job.extracts).toEqual([{slot:1,text:'water'}]);
    const prompt = externalPrompt(next.job.packet);
    for (const hidden of ['Private', 'secret', sourceCid, ask.record.body, 'hidden-']) expect(prompt).not.toContain(hidden);
    expect(prompt.endsWith(canonicalJson(next.job.packet))).toBe(true);
    const incoming = parseExternalDraft(JSON.stringify({ ...result,jobId:next.job.packet.jobId }));
    expect(() => reviewDraft(earlier.batch,earlier.job,incoming)).toThrow(/another job/);
    const sibling = createInquiryNote({ ...ask.record,kind:'reply',inReplyToCid:ask.cid,body:'Sibling' });
    const current = appendInquiry(next.batch,sibling);
    const approved = approveDraft(current,next.job,incoming);
    const bytes = await exportInquiryCar(approved.batch,baseCar);
    const restored = await ingestSkyBatch({ urls:[],files:[{ name:'thread.car',bytes }] },io);
    expect(replayApproval(restored, first.receipt)).toEqual(job);
    expect(replayApproval(restored, approved.receipt)).toEqual(next.job);
    expect(next.job.receipt.slots[0]?.startUtf16).toBe(answer.lastIndexOf('water'));
    const turns = conversationTurns(restored.nodes);
    expect(turns).toEqual(conversationTurns([...restored.nodes].reverse()));
    expect(turns.map(t=>t.cid)).toContain(sibling.cid);
    expect(turns.find(t=>t.cid===next.job.receipt.questionCid)?.links).toEqual([{kind:'About',cid:sourceCid}]);
    expect(turns.find(t=>t.cid===approved.receipt.replyCid)?.links).toEqual([
      {kind:'Reply to',cid:next.job.receipt.questionCid},{kind:'Consulted',cid:sourceCid}]);
    expect(first.batch.inquiryCids).toHaveLength(2);
  });
  it('13B rejects oversized returns and questions before changing the exchange', async () => {
    const { batch, slot } = await setup();
    expect(() => parseExternalDraft('é'.repeat(16385))).toThrow(/32 KiB/);
    expect(() => parseExternalDraft('```json\n{}\n```')).toThrow(/Markdown/);
    expect(() => prepareFollowUp(batch,slot,'Me','字'.repeat(3000),'ollama')).toThrow(/limit/);
    expect(batch.inquiryCids).toHaveLength(1);
  });
  it('runs one stdin/stdout fixture without the workspace or a model', async () => {
    const { job,batch } = await setup('external');
    const cli = spawnSync(process.execPath,['scripts/sky-worker.mjs','fixture'],{ input:canonicalJson(job.packet),encoding:'utf8' });
    expect(cli.status,cli.stderr).toBe(0);
    expect(reviewDraft(batch,job,JSON.parse(cli.stdout)).record.body).toContain('Offline rehearsal');
  });
  it('uses the previewed bytes once on loopback and never retries on failure', async () => {
    const { job,result } = await setup('ollama');
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ done:true,message:{ content:JSON.stringify(result.draft) } }))
      .mockResolvedValueOnce(new Response(null,{ status:404 }));
    vi.stubGlobal('fetch',fetcher);
    try {
      expect(await runWorker(job.packet,'ollama')).toEqual(result);
      expect(fetcher).toHaveBeenCalledWith('http://127.0.0.1:11434/api/chat', expect.objectContaining({ body:canonicalJson(job.packet.request), redirect:'error' }));
      await expect(runWorker(job.packet,'ollama')).rejects.toThrow(/404/);
      expect(fetcher).toHaveBeenCalledTimes(2);
    } finally { vi.unstubAllGlobals(); }
  });
});
