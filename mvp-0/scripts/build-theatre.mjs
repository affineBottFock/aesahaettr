// One portable performance, including the real inspection and deliberation kernels.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = resolve(process.env.AESA_SITE_OUT || join(root, '../site'));
const bundle = await rolldown({ input: join(root, 'view/theatre.js'), platform: 'browser' });
try {
  const { output } = await bundle.generate({ format: 'iife', name: 'Theatre', minify: true });
  const [script] = output;
  if (output.length !== 1 || script.type !== 'chunk' || script.imports.length || /node:|<\/script/i.test(script.code)) {
    throw new Error('Expected one self-contained Theatre script');
  }
  const page = readFileSync(join(root, 'view/theatre.html'), 'utf8')
    .replace('<!-- BUNDLE -->', () => `<script>${script.code}\nTheatre.mountTheatre(document);</script>`);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'theatre.html'), page);
  console.log(`[theatre] ${Buffer.byteLength(page)} bytes`);
} finally {
  await bundle.close();
}

// Loaded only on demand. Share the viewer's single state, camera and canvases.
for (const entry of ['theatre-sky.js', 'sky-inquiry.js', 'collection-worker.js']) {
  const lens = await rolldown({
    input: join(root, 'view', entry), platform: 'browser', moduleTypes: { '.html': 'text', '.css': 'text' },
    external: ['./state.js', './ui.js', './lorentz.js', './backend.js', './sky-camera.js'],
  });
  try {
    await lens.write({ format: 'esm', minify: true, file: join(out, 'viewer', entry) });
  } finally {
    await lens.close();
  }
}
