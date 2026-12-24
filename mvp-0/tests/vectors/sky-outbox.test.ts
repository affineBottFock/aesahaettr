import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error The viewer is plain browser JS; its controls are replaced below.
import { skyOutbox } from '../../view/sky-outbox.js';

function harness() {
  const enable = { onclick: async () => {}, setAttribute: vi.fn() };
  const retry = { hidden:true, onclick: async () => {} };
  const status = { textContent:'' };
  const controls = new Map<string, object>([['#writeSky', enable], ['#retrySky', retry], ['#writeStatus', status]]);
  const writer = { write:vi.fn(async (_bytes: Uint8Array) => {}), close:vi.fn(async () => {}), abort:vi.fn(async () => {}) };
  const folder = {
    requestPermission:vi.fn(async () => 'granted'),
    getFileHandle:vi.fn(async (_name: string, options?: { create:boolean }) => {
      if (!options?.create) throw Object.assign(new Error('Missing'), { name:'NotFoundError' });
      return { createWritable:async () => writer };
    }),
  };
  const encode = vi.fn(async (s: { inquiryCids:string[] }) => new Uint8Array([s.inquiryCids.length]));
  const controller = new AbortController();
  const box = skyOutbox({ querySelector:(id:string) => controls.get(id) }, controller.signal, encode);
  box.attach(folder);
  return { box, folder, writer, enable, retry, status, encode, controller };
}

describe('Sky local landing outbox', () => {
  it('keeps watching read-only until a grant; does not send pending notes just by opting in', async () => {
    const { box, folder, enable, retry, encode, status } = harness();
    box.landed({ inquiryCids:['a'] }, 'a');
    folder.requestPermission.mockResolvedValueOnce('denied');
    await enable.onclick();
    expect(status.textContent).toContain('read-only');
    await enable.onclick();
    expect(folder.requestPermission).toHaveBeenCalledWith({ mode:'readwrite' });
    expect(encode).not.toHaveBeenCalled();
    expect(retry.hidden).toBe(false);
    box.confirmed(['other']);
    expect(box.dirty).toBe(true);
    box.confirmed(['a']);
    expect(box.dirty).toBe(false);
    expect(folder.getFileHandle).not.toHaveBeenCalled();
  });

  it('serializes independent snapshots and never echoes an incoming confirmation', async () => {
    const { box, enable, writer, folder } = harness();
    await enable.onclick();
    await Promise.all([box.landed({ inquiryCids:['a'] }, 'a'), box.landed({ inquiryCids:['a','b'] }, 'b')]);
    box.confirmed(['a','b']);
    expect(writer.write.mock.calls.map(([bytes]) => bytes[0])).toEqual([1,2]);
    expect(writer.close).toHaveBeenCalledTimes(2);
    const names = folder.getFileHandle.mock.calls.filter(([,o]) => o?.create).map(([n]) => n);
    expect(new Set(names).size).toBe(2);
    expect(box.dirty).toBe(false);
  });

  it('reports failure without discarding a local note and retries only on request', async () => {
    const { box, enable, writer, retry, status } = harness();
    await enable.onclick();
    writer.write.mockRejectedValueOnce(new Error('Full'));
    await box.landed({ inquiryCids:['a'] }, 'a');
    expect(writer.abort).toHaveBeenCalledOnce();
    expect(status.textContent).toContain('Full');
    expect(box.dirty).toBe(true);
    expect(retry.hidden).toBe(false);
    await retry.onclick();
    expect(writer.close).toHaveBeenCalledOnce();
    expect(box.dirty).toBe(false);
  });

  it('does not overwrite a collision or continue after a watch session ends', async () => {
    const { box, enable, writer, folder, retry, status } = harness();
    await enable.onclick();
    folder.getFileHandle.mockResolvedValueOnce({ createWritable:async () => writer });
    await box.landed({ inquiryCids:['a'] }, 'a');
    expect(status.textContent).toContain('already exists');
    const queued = retry.onclick();
    box.attach(null);
    await queued;
    expect(writer.write).not.toHaveBeenCalled();
    expect(box.dirty).toBe(true);
  });
});
