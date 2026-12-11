/**
 * Post-build gate for dist-lib: verifies all React 19 commit-phase compat
 * patches from scripts/vite/radixReact19CompatPlugin.ts survived bundling and
 * minification across every JS chunk in dist-lib/**\/*.js.
 *
 * Usage: node scripts/check-lib-radix-compat.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist-lib');

/**
 * @param {string} dir
 * @param {string[]} files
 */
function walk(dir, files = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      walk(full, files);
      continue;
    }
    if (ent.name.endsWith('.js')) files.push(full);
  }
  return files;
}

if (!fs.existsSync(DIST)) {
  console.error('check-lib-radix-compat: dist-lib/ is missing; run npm run build:lib first');
  process.exit(1);
}

const jsFiles = walk(DIST);
if (jsFiles.length === 0) {
  console.error('check-lib-radix-compat: dist-lib/ has no .js files');
  process.exit(1);
}

const jsChunks = jsFiles.map((file) => ({
  rel: path.relative(ROOT, file),
  content: fs.readFileSync(file, 'utf8'),
}));

/**
 * Locate all `__name(..., "<name>")` tagged function/component bodies across built JS chunks.
 * @param {string} name
 * @param {{ startToken?: string; maxLookback?: number }} [opts]
 */
function findNamedBodies(name, opts = {}) {
  const { startToken, maxLookback = 4000 } = opts;
  const re = new RegExp(`,\\s*"${name}"\\)`, 'g');
  /** @type {Array<{ rel: string; body: string }>} */
  const matches = [];
  for (const { rel, content } of jsChunks) {
    for (const match of content.matchAll(re)) {
      const end = match.index + match[0].length;
      let start = Math.max(0, match.index - maxLookback);
      if (startToken) {
        const tokenIdx = content.lastIndexOf(startToken, match.index);
        if (tokenIdx >= start) start = tokenIdx;
      }
      matches.push({ rel, body: content.slice(start, end) });
    }
  }
  return matches;
}

const errors = [];

const poppers = findNamedBodies('Popper', { startToken: '__scopePopper', maxLookback: 1400 });
if (
  poppers.length === 0 ||
  poppers.some((m) => !m.body.includes('subscribeToAnchorChange') || !m.body.includes('anchorRef'))
) {
  errors.push(
    'missing patched @radix-ui/react-popper Popper (expected anchorRef + subscribeToAnchorChange in dist-lib/**/*.js)',
  );
}

const popperContents = findNamedBodies('PopperContent', {
  startToken: 'forwardRef(',
  maxLookback: 8000,
});
if (
  popperContents.length === 0 ||
  popperContents.some((m) => !m.body.includes('subscribeToAnchorChange'))
) {
  errors.push(
    'missing patched @radix-ui/react-popper PopperContent (expected subscribeToAnchorChange in dist-lib/**/*.js)',
  );
}

const useIdModerns = findNamedBodies('useIdModern', { startToken: 'function ', maxLookback: 400 });
if (useIdModerns.length === 0) {
  errors.push('missing patched @radix-ui/react-id useIdModern in dist-lib/**/*.js');
}

const usePresences = findNamedBodies('usePresence', {
  startToken: 'function ',
  maxLookback: 3000,
});
if (
  usePresences.length === 0 ||
  usePresences.some(
    (m) => /\buseState\b/.test(m.body) || !m.body.includes('addEventListener("animationend"'),
  )
) {
  errors.push(
    'missing patched @radix-ui/react-presence usePresence (expected ref-callback animationend listener without node useState in dist-lib/**/*.js)',
  );
}

const presenceChunks = new Set(usePresences.map((m) => m.rel));
const useStateMachines = findNamedBodies('useStateMachine', {
  startToken: 'function ',
  maxLookback: 600,
}).filter((m) => presenceChunks.has(m.rel));
if (
  useStateMachines.length === 0 ||
  useStateMachines.some(
    (m) =>
      m.body.includes('useReducer') || !m.body.includes('useState') || !m.body.includes('useRef'),
  )
) {
  errors.push(
    'missing patched @radix-ui/react-presence useStateMachine (expected useState+useRef without useReducer in dist-lib/**/*.js)',
  );
}

const rovingFocusImpls = findNamedBodies('RovingFocusGroupImpl', {
  startToken: 'forwardRef(',
  maxLookback: 4000,
});
if (
  rovingFocusImpls.length === 0 ||
  rovingFocusImpls.some(
    (m) =>
      m.body.includes('useState(0)') ||
      !/\.current\s*\+=\s*1/.test(m.body) ||
      !m.body.includes('Math.max(0,'),
  )
) {
  errors.push(
    'missing patched @radix-ui/react-roving-focus RovingFocusGroupImpl (expected ref-based focusableItemsCount without useState(0) in dist-lib/**/*.js)',
  );
}

const useSizes = findNamedBodies('useSize', { startToken: 'function ', maxLookback: 1500 });
if (
  useSizes.length === 0 ||
  useSizes.some((m) => !m.body.includes('useRef(') || !/\.current\s*!==\s*void 0/.test(m.body))
) {
  errors.push(
    'missing patched @radix-ui/react-use-size useSize (expected sizeRef clear guard in dist-lib/**/*.js)',
  );
}

const tooltips = findNamedBodies('Tooltip', { startToken: '__scopeTooltip', maxLookback: 2500 });
if (
  tooltips.length === 0 ||
  tooltips.some(
    (m) => !m.body.includes('subscribeToTriggerChange') || !m.body.includes('triggerRef'),
  )
) {
  errors.push(
    'missing patched @radix-ui/react-tooltip Tooltip (expected triggerRef + subscribeToTriggerChange in dist-lib/**/*.js)',
  );
}

const tooltipHoverables = findNamedBodies('TooltipContentHoverable', {
  startToken: 'forwardRef(',
  maxLookback: 4000,
});
if (
  tooltipHoverables.length === 0 ||
  tooltipHoverables.some((m) => !m.body.includes('subscribeToTriggerChange'))
) {
  errors.push(
    'missing patched @radix-ui/react-tooltip TooltipContentHoverable (expected subscribeToTriggerChange in dist-lib/**/*.js)',
  );
}

// CollapsibleContentImpl is currently tree-shaken out of dist-lib.
// If CollapsibleContent is ever bundled, require the patched isPresentRef guard to be present.
const collapsibleContentImpls = findNamedBodies('CollapsibleContentImpl', {
  startToken: 'forwardRef(',
  maxLookback: 4000,
});
if (collapsibleContentImpls.some((m) => !/\.current\s*!==/.test(m.body))) {
  errors.push(
    'unpatched @radix-ui/react-collapsible CollapsibleContentImpl found in dist-lib/**/*.js (missing isPresentRef guard)',
  );
}

if (errors.length > 0) {
  console.error('check-lib-radix-compat: failed');
  for (const err of errors) console.error(`  ${err}`);
  process.exit(1);
}

console.log(`check-lib-radix-compat: ok (${jsChunks.length} JS chunks verified)`);
