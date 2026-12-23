// Copies the Claude Agent SDK's ESM runtime (sdk.mjs and its chunks) into
// dist/vendor. Workers load it inside the container next to the system `claude`.
import { cpSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
cpSync(join(root, "node_modules", "ws"), join(root, "dist", "vendor", "ws"), { recursive: true });
const source = join(root, 'node_modules', '@anthropic-ai', 'claude-agent-sdk');
const target = join(root, 'dist', 'vendor', 'claude-agent-sdk');
rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
for (const name of readdirSync(source)) {
  if (name === 'sdk.mjs' || /^core-[\w]+\.mjs$/.test(name) || name === 'package.json' || name === 'LICENSE.md') cpSync(join(source, name), join(target, name));
}

// The OpenCode SDK client, used by its worker.
cpSync(join(root, 'node_modules', '@opencode-ai', 'sdk', 'dist'), join(root, 'dist', 'vendor', 'opencode-sdk'), {
  recursive: true, filter: source => !/\.d\.ts$|\.map$/.test(source),
});

// pi's agent loop, which 领航 runs on in the backend: the package's own bundle, which needs nothing from node_modules.
const pi = join(root, 'dist', 'vendor', 'pi');
cpSync(join(root, 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'bundle'), pi, { recursive: true, filter: source => !/\.map$/.test(source) });
cpSync(join(root, 'node_modules', '@earendil-works', 'pi-coding-agent', 'package.json'), join(pi, 'package.json'));

// xterm.js for the in-App terminal (loaded by the renderer as a classic script).
const ui = join(root, 'ui', 'vendor');
rmSync(ui, { recursive: true, force: true });
mkdirSync(ui, { recursive: true });
cpSync(join(root, 'node_modules', '@xterm', 'xterm', 'lib', 'xterm.js'), join(ui, 'xterm.js'));
cpSync(join(root, 'node_modules', '@xterm', 'xterm', 'css', 'xterm.css'), join(ui, 'xterm.css'));

// KaTeX draws the formulas in answers (ui/js/markdown.js); its stylesheet finds the fonts in fonts/ next to it.
const katex = join(root, 'node_modules', 'katex', 'dist');
mkdirSync(join(ui, 'katex'), { recursive: true });
for (const name of ['katex.min.js', 'katex.min.css']) cpSync(join(katex, name), join(ui, 'katex', name));
cpSync(join(katex, 'fonts'), join(ui, 'katex', 'fonts'), { recursive: true, filter: source => !/\.(woff|ttf)$/.test(source) });
cpSync(join(root, 'node_modules', 'katex', 'LICENSE'), join(ui, 'katex', 'LICENSE'));

// Mermaid draws ```mermaid blocks in answers (ui/js/diagram.js loads it when one first appears).
mkdirSync(join(ui, 'mermaid'), { recursive: true });
cpSync(join(root, 'node_modules', 'mermaid', 'dist', 'mermaid.min.js'), join(ui, 'mermaid', 'mermaid.min.js'));
cpSync(join(root, 'node_modules', 'mermaid', 'LICENSE'), join(ui, 'mermaid', 'LICENSE'));

// PDFium is loaded only by the backend's PDF worker. Ship the Node entry point, WASM and notices.
const pdfium = join(root, 'node_modules', '@hyzyla', 'pdfium');
for (const file of ['dist/index.esm.js', 'dist/pdfium.wasm', 'LICENSE.md', 'THIRD_PARTY_NOTICES.md']) {
  cpSync(join(pdfium, file), join(root, 'dist', 'vendor', 'pdfium', file.replace(/^dist\//, '')));
}

// A hash of the compiled backend: the App replaces a local backend of another build.
{
  const { createHash } = await import('node:crypto');
  const { readFileSync, writeFileSync } = await import('node:fs');
  const dist = join(root, 'dist');
  const hash = createHash('sha256');
  for (const name of readdirSync(dist).filter(name => name.endsWith('.js')).sort()) hash.update(name).update(readFileSync(join(dist, name)));
  hash.update(readFileSync(join(root, 'template', 'scripts', 'project_browser.py')));
  hash.update(readFileSync(join(pdfium, 'package.json')));
  writeFileSync(join(dist, 'build-id'), hash.digest('hex').slice(0, 12) + '\n');
}

// The desktop's container browser. Preserve noVNC's ES modules, bundled codecs and licenses.
cpSync(join(root, 'node_modules', '@novnc', 'novnc'), join(ui, 'novnc'), { recursive: true });
