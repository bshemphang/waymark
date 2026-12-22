// Build the Waymark Custom UI static resource.
// esbuild bundles src/custom-ui/index.jsx (React) plus styles.css
// into static/waymark-ui/bundle.js and bundle.css, and copies the
// shell index.html alongside. No dev server, no framework beyond
// React, no paid dependency. The Forge deploy uploads static/ as-is,
// so this build must run before forge lint and forge deploy.
// Performance budget, enforced here: the shipped JS plus CSS must
// stay under 300 KB gzipped. The build fails loudly when it does not.
import { build } from 'esbuild';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outdir = join(root, 'static', 'waymark-ui');
const BUDGET_BYTES = 300 * 1024;

// Versioned filenames: bundle-<version>.js and bundle-<version>.css.
// The filenames bundle.js and bundle.css never change between
// deploys, so a browser or edge cache can keep serving an old
// bundle.css while the JS is current, and the live page then runs
// new code under old rules. A new version gets new URLs, so a stale
// cached file can never be served for it.
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const jsName = 'bundle-' + version + '.js';
const cssName = 'bundle-' + version + '.css';

mkdirSync(outdir, { recursive: true });

// Clear bundles from earlier versions, so the resource never ships
// a stale bundle.js or bundle.css alongside the versioned ones.
for (const file of readdirSync(outdir)) {
  if (/^bundle(-.*)?\.(js|css)$/.test(file)) rmSync(join(outdir, file));
}

await build({
  entryPoints: [join(root, 'src', 'custom-ui', 'index.jsx')],
  bundle: true,
  minify: true,
  sourcemap: false,
  target: ['es2020'],
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
  outdir,
  entryNames: 'bundle',
  loader: { '.css': 'css' },
  logLevel: 'warning',
});

// Rename the built files to their versioned names and point the
// shell at them, so each release ships fresh URLs. The shell is
// read from source and written out with the versioned names.
renameSync(join(outdir, 'bundle.js'), join(outdir, jsName));
renameSync(join(outdir, 'bundle.css'), join(outdir, cssName));
const shell = readFileSync(join(root, 'src', 'custom-ui', 'index.html'), 'utf8')
  .replace('bundle.css', cssName)
  .replace('bundle.js', jsName);
writeFileSync(join(outdir, 'index.html'), shell);

function gzipped(path) {
  return gzipSync(readFileSync(path)).length;
}

const js = gzipped(join(outdir, jsName));
const css = gzipped(join(outdir, cssName));
const total = js + css;
console.log('Custom UI bundle: ' + jsName + ' ' + js + ' bytes gzipped, ' + cssName + ' ' + css + ' bytes gzipped, total ' + total + ' bytes gzipped (budget ' + BUDGET_BYTES + ').');
if (total > BUDGET_BYTES) {
  console.error('Custom UI bundle exceeds the 300 KB gzipped budget.');
  process.exit(1);
}

// Container guard: the centered column is a literal width on .wm
// plus a literal max-width on body, never a custom property. A
// var() indirection failed live once, and the literal rule has been
// re-verified in a real browser, so the build refuses to ship a
// bundle that lost either rule. The inline style on the .wm element
// in index.jsx is the third mechanism, the imperative !important in
// the CommandCenter effect is the fourth, and the explicit
// box-sizing on .wm and body is the fifth: the * rule has zero
// specificity, so any wrapper rule resetting box-sizing to
// content-box would widen the padded container by 48px.
const cssText = readFileSync(join(outdir, cssName), 'utf8');
const jsText = readFileSync(join(outdir, jsName), 'utf8');
const containerOk = cssText.includes('.wm{width:1150px!important')
  && cssText.includes('body{') && cssText.includes('max-width:1150px')
  && cssText.includes('box-sizing:border-box')
  && !cssText.includes('var(--max-width)')
  && jsText.includes('width:"1150px"') && jsText.includes('maxWidth:"100%"')
  && jsText.includes('setProperty("width","1150px","important")');
if (!containerOk) {
  console.error('Custom UI bundle lost the literal 1150px container rule.');
  process.exit(1);
}
console.log('Container guard: literal 1150px !important .wm rule, body max-width, box-sizing, inline container style, and imperative !important present.');
