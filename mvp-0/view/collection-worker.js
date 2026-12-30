import { hashSelection } from './collection-hash.ts';

// Dedicated to one approved read. The caller terminates this worker on cancel.
self.onmessage = async ({ data }) => {
  let last = 0;
  try {
    const result = await hashSelection(data, bytes => {
      const now = performance.now();
      if (now - last >= 100) { last = now; self.postMessage({ bytes }); }
    });
    self.postMessage({ result });
  } catch (error) {
    self.postMessage({ error: error.message || 'Local check failed.' });
  }
};
