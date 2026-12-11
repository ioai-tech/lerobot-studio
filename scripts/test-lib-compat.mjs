/**
 * Verify the built `dist-lib/lerobot.es.js` production library against an
 * isolated React version (e.g. 19.2 or 19.3) and host bundler (vite or
 * webpack 5) without mutating package.json or package-lock.json.
 *
 * Mirrors the real host embedding pattern from ioai-tech/lerobot-studio#152:
 * - `NODE_ENV=production`, minified bundle
 * - `createRoot()` + `createElement(LeRobotViewer, { dataSource })`
 * - LeRobot v3 dataset served over HTTP with Range (206) support
 * - 60x effect-chained `<LeRobotViewer>` remounts (catches React #185)
 * - 60x React 19.2+ `<Activity mode="hidden" | "visible">` cycles
 *
 * Examples:
 *   node scripts/test-lib-compat.mjs --react 19.2 --bundler vite
 *   node scripts/test-lib-compat.mjs --react 19.2 --bundler webpack
 *   node scripts/test-lib-compat.mjs --react 19.3 --bundler vite
 *   node scripts/test-lib-compat.mjs --react 19.3 --bundler webpack
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST_LIB = path.join(ROOT, 'dist-lib');
const FIXTURE_DATASET = path.join(ROOT, 'tests', 'fixtures', 'datasets', 'lerobotv3');

function parseArgs(argv) {
  const opts = {
    react: 'workspace',
    bundler: 'vite',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--react' && argv[i + 1]) {
      opts.react = argv[++i];
    } else if (arg === '--bundler' && argv[i + 1]) {
      opts.bundler = argv[++i].toLowerCase();
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`);
    }
  }
  if (!['vite', 'webpack'].includes(opts.bundler)) {
    throw new Error(`Unsupported --bundler "${opts.bundler}" (expected "vite" or "webpack")`);
  }
  return opts;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.parquet': 'application/octet-stream',
  '.mp4': 'video/mp4',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

function startStaticServer(roots) {
  let range206Count = 0;
  const server = createServer((req, res) => {
    const rawPath = (req.url || '/').split('?')[0];
    const cleanPath = decodeURIComponent(rawPath);
    let filePath = null;
    for (const [prefix, dir] of roots) {
      if (cleanPath === prefix || cleanPath.startsWith(prefix)) {
        const rel = cleanPath.slice(prefix.length).replace(/^\/+/, '');
        const candidate = path.resolve(dir, rel || 'index.html');
        if (
          candidate.startsWith(dir) &&
          fs.existsSync(candidate) &&
          fs.statSync(candidate).isFile()
        ) {
          filePath = candidate;
          break;
        }
      }
    }
    if (!filePath) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const stat = fs.statSync(filePath);
    const total = stat.size;
    const rangeHeader = req.headers.range;

    if (req.method === 'HEAD') {
      res.writeHead(200, {
        'content-type': contentType,
        'content-length': String(total),
        'accept-ranges': 'bytes',
      });
      res.end();
      return;
    }

    if (rangeHeader && /^bytes=\d*-\d*$/.test(rangeHeader)) {
      const [startStr, endStr] = rangeHeader.replace('bytes=', '').split('-');
      let start = startStr ? Number.parseInt(startStr, 10) : 0;
      let end = endStr ? Number.parseInt(endStr, 10) : total - 1;
      if (!startStr && endStr) {
        const suffix = Number.parseInt(endStr, 10);
        start = Math.max(0, total - suffix);
        end = total - 1;
      }
      if (start >= total || end >= total || start > end) {
        res.writeHead(416, { 'content-range': `bytes */${total}` });
        res.end();
        return;
      }
      range206Count += 1;
      res.writeHead(206, {
        'content-type': contentType,
        'content-length': String(end - start + 1),
        'content-range': `bytes ${start}-${end}/${total}`,
        'accept-ranges': 'bytes',
      });
      fs.createReadStream(filePath, { start, end }).pipe(res);
      return;
    }

    res.writeHead(200, {
      'content-type': contentType,
      'content-length': String(total),
      'accept-ranges': 'bytes',
    });
    fs.createReadStream(filePath).pipe(res);
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        getRange206Count: () => range206Count,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

function collectJsText(dir) {
  let combined = '';
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      combined += collectJsText(full);
    } else if (ent.name.endsWith('.js')) {
      combined += fs.readFileSync(full, 'utf8');
    }
  }
  return combined;
}

const opts = parseArgs(process.argv.slice(2));
if (!fs.existsSync(path.join(DIST_LIB, 'lerobot.es.js'))) {
  throw new Error('dist-lib/lerobot.es.js is missing; run npm run build:lib first');
}

const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
let tempEnvDir = '';
let hostDir = '';

try {
  const packagesToInstall = [];
  if (opts.react !== 'workspace') {
    packagesToInstall.push(`react@${opts.react}`, `react-dom@${opts.react}`);
  }
  if (opts.bundler === 'webpack') {
    packagesToInstall.push(
      'webpack@5.113.0',
      'webpack-cli@6.0.1',
      'css-loader@7.1.5',
      'style-loader@4.0.0',
    );
  }

  let reactDir = path.join(ROOT, 'node_modules');
  let webpackDir = reactDir;

  if (packagesToInstall.length > 0) {
    tempEnvDir = fs.mkdtempSync(path.join(tmpdir(), 'lerobot-lib-compat-env-'));
    fs.writeFileSync(
      path.join(tempEnvDir, 'package.json'),
      JSON.stringify({ name: 'lerobot-compat-env', private: true }, null, 2),
    );
    console.log(`[test-lib-compat] Installing isolated packages: ${packagesToInstall.join(' ')}`);
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        execFileSync(
          npmBin,
          ['install', '--no-audit', '--no-fund', '--no-package-lock', ...packagesToInstall],
          { cwd: tempEnvDir, stdio: 'inherit' },
        );
        break;
      } catch (err) {
        if (attempt === maxAttempts) throw err;
        console.warn(
          `[test-lib-compat] npm install attempt ${attempt}/${maxAttempts} failed; retrying...`,
        );
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, attempt * 2000);
      }
    }
    const installedModules = path.join(tempEnvDir, 'node_modules');
    if (opts.react !== 'workspace') {
      reactDir = installedModules;
    }
    if (opts.bundler === 'webpack') {
      webpackDir = installedModules;
    }
  }

  const installedReactPkg = JSON.parse(
    fs.readFileSync(path.join(reactDir, 'react', 'package.json'), 'utf8'),
  );
  const installedReactDomPkg = JSON.parse(
    fs.readFileSync(path.join(reactDir, 'react-dom', 'package.json'), 'utf8'),
  );
  if (opts.react !== 'workspace') {
    const cleanRequested = opts.react.replace(/^[~^]/, '');
    if (
      installedReactPkg.version !== cleanRequested &&
      !installedReactPkg.version.startsWith(`${cleanRequested}.`)
    ) {
      throw new Error(
        `[test-lib-compat] Expected react@${opts.react} but resolved react@${installedReactPkg.version}`,
      );
    }
    if (installedReactDomPkg.version !== installedReactPkg.version) {
      throw new Error(
        `[test-lib-compat] Version mismatch: react@${installedReactPkg.version} vs react-dom@${installedReactDomPkg.version}`,
      );
    }
  }
  console.log(
    `[test-lib-compat] Building & testing dist-lib with react=${installedReactPkg.version}, bundler=${opts.bundler}`,
  );

  hostDir = fs.mkdtempSync(path.join(tmpdir(), 'lerobot-lib-compat-host-'));
  const outDir = path.join(hostDir, 'dist');
  const libEntry = path.join(DIST_LIB, 'lerobot.es.js');
  const libCss = path.join(DIST_LIB, 'lerobot-studio.css');

  fs.writeFileSync(
    path.join(hostDir, 'main.js'),
    `
import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { LeRobotViewer } from ${JSON.stringify(libEntry)};
import ${JSON.stringify(libCss)};

window.__REACT_VERSION__ = React.version;

const params = new URLSearchParams(window.location.search);
const mode = params.get('mode') || 'dataset';

const DATASET_FILES = [
  'meta/info.json',
  'meta/tasks.parquet',
  'meta/episodes/chunk-000/file-000.parquet',
  'data/chunk-000/file-000.parquet',
  'videos/observation.images.cam/chunk-000/file-000.mp4',
  'videos/observation.images.cam/chunk-000/file-001.mp4',
];

function createFixtureDataSource() {
  const base = new URL('/dataset/', window.location.origin);
  async function read(filePath, init) {
    if (!DATASET_FILES.includes(filePath)) throw new Error('Not in dataset: ' + filePath);
    const res = await fetch(new URL(filePath, base), init);
    if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + filePath);
    return res;
  }
  return {
    async exists(filePath) {
      return DATASET_FILES.includes(filePath);
    },
    async readText(filePath) {
      return (await read(filePath)).text();
    },
    async readBytes(filePath) {
      return new Uint8Array(await (await read(filePath)).arrayBuffer());
    },
    async readRange(filePath, start, end) {
      const rangeHeader =
        start < 0
          ? 'bytes=' + start
          : end === undefined
            ? 'bytes=' + start + '-'
            : 'bytes=' + start + '-' + Math.max(start, end - 1);
      const res = await read(filePath, { headers: { Range: rangeHeader } });
      const bytes = new Uint8Array(await res.arrayBuffer());
      const cr = res.headers.get('content-range');
      const m = cr && /^bytes (\\d+)-(\\d+)\\/(\\d+)$/.exec(cr);
      if (m) {
        return { bytes, start: Number(m[1]), size: Number(m[3]) };
      }
      return { bytes, start: 0, size: bytes.length };
    },
    async getSize(filePath) {
      const res = await read(filePath, { method: 'HEAD' });
      const len = Number(res.headers.get('content-length'));
      return Number.isFinite(len) ? len : null;
    },
    async getObjectUrl(filePath) {
      return new URL(filePath, base).href;
    },
    clear() {},
    async listPaths() {
      return DATASET_FILES;
    },
  };
}

function DatasetScenario() {
  const dataSource = useMemo(() => createFixtureDataSource(), []);
  return React.createElement(
    'div',
    { style: { width: '1280px', height: '800px' } },
    React.createElement(LeRobotViewer, { dataSource, language: 'en' }),
  );
}

function RemountScenario() {
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (step < 60) {
      setStep((s) => s + 1);
    }
  }, [step]);
  return React.createElement(
    'div',
    { 'data-testid': 'remount-step', 'data-step': String(step), style: { width: '1000px', height: '600px' } },
    React.createElement(LeRobotViewer, { key: step }),
  );
}

function ActivityScenario() {
  const Activity = React.Activity;
  const [cycle, setCycle] = useState(0);
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    if (cycle >= 60) return;
    if (visible) {
      setVisible(false);
    } else {
      setVisible(true);
      setCycle((c) => c + 1);
    }
  }, [cycle, visible]);
  if (!Activity) {
    return React.createElement('div', { 'data-testid': 'activity-cycle', 'data-cycle': 'unsupported' });
  }
  return React.createElement(
    'div',
    {
      'data-testid': 'activity-cycle',
      'data-cycle': String(cycle),
      style: { width: '1000px', height: '600px' },
    },
    React.createElement(
      Activity,
      { mode: visible ? 'visible' : 'hidden' },
      React.createElement(LeRobotViewer),
    ),
  );
}

const App =
  mode === 'remount' ? RemountScenario : mode === 'activity' ? ActivityScenario : DatasetScenario;

createRoot(document.getElementById('root')).render(React.createElement(App));
`,
  );

  if (opts.bundler === 'vite') {
    fs.writeFileSync(
      path.join(hostDir, 'index.html'),
      '<!doctype html><html><body><div id="root"></div><script type="module" src="/main.js"></script></body></html>',
    );
    fs.writeFileSync(
      path.join(hostDir, 'vite.config.mjs'),
      `
export default {
  root: ${JSON.stringify(hostDir)},
  resolve: {
    alias: {
      react: ${JSON.stringify(path.join(reactDir, 'react'))},
      'react-dom': ${JSON.stringify(path.join(reactDir, 'react-dom'))},
      'use-sync-external-store': ${JSON.stringify(path.join(ROOT, 'node_modules', 'use-sync-external-store'))},
    },
  },
  build: {
    outDir: ${JSON.stringify(outDir)},
    minify: true,
  },
};
`,
    );
    execFileSync(
      path.join(ROOT, 'node_modules', '.bin', 'vite'),
      ['build', '--config', path.join(hostDir, 'vite.config.mjs')],
      { cwd: ROOT, env: { ...process.env, NODE_ENV: 'production' }, stdio: 'inherit' },
    );
  } else {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(
      path.join(outDir, 'index.html'),
      '<!doctype html><html><body><div id="root"></div><script src="/bundle.js"></script></body></html>',
    );
    fs.writeFileSync(
      path.join(hostDir, 'webpack.config.cjs'),
      `
const path = require('node:path');
module.exports = {
  mode: 'production',
  entry: ${JSON.stringify(path.join(hostDir, 'main.js'))},
  output: {
    path: ${JSON.stringify(outDir)},
    filename: 'bundle.js',
    publicPath: '/',
  },
  experiments: {
    asyncWebAssembly: true,
  },
  resolve: {
    alias: {
      react: ${JSON.stringify(path.join(reactDir, 'react'))},
      'react-dom': ${JSON.stringify(path.join(reactDir, 'react-dom'))},
      'use-sync-external-store': ${JSON.stringify(path.join(ROOT, 'node_modules', 'use-sync-external-store'))},
    },
    modules: [${JSON.stringify(reactDir)}, ${JSON.stringify(path.join(ROOT, 'node_modules'))}],
  },
  resolveLoader: {
    modules: [${JSON.stringify(webpackDir)}, ${JSON.stringify(path.join(ROOT, 'node_modules'))}],
  },
  module: {
    rules: [
      {
        test: /\\.css$/i,
        use: ['style-loader', 'css-loader'],
      },
      {
        test: /\\.wasm$/i,
        type: 'asset/resource',
      },
    ],
  },
};
`,
    );
    execFileSync(
      process.execPath,
      [
        path.join(webpackDir, 'webpack-cli', 'bin', 'cli.js'),
        '--config',
        path.join(hostDir, 'webpack.config.cjs'),
      ],
      { cwd: hostDir, env: { ...process.env, NODE_ENV: 'production' }, stdio: 'inherit' },
    );
  }

  // Verify the built host actually bundled minified production React.
  const builtJs = collectJsText(outDir);
  if (!builtJs.includes('react.dev/errors/')) {
    throw new Error(
      '[test-lib-compat] Built host bundle does not appear to contain production React',
    );
  }
  if (builtJs.includes('react-dom-client.development')) {
    throw new Error('[test-lib-compat] Built host bundle unexpectedly includes development React');
  }

  const server = await startStaticServer([
    ['/dataset/', FIXTURE_DATASET],
    ['/', outDir],
  ]);

  const browser = await chromium.launch({ headless: true });
  try {
    // 1. Real dataset load over HTTP with Range support
    {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
      const errors = [];
      page.on('pageerror', (err) => errors.push(err.message));
      await page.goto(`${server.url}/?mode=dataset`, { waitUntil: 'domcontentloaded' });
      const reactVersion = await page.evaluate(() => window.__REACT_VERSION__);
      if (reactVersion !== installedReactPkg.version) {
        throw new Error(`Expected React.version=${installedReactPkg.version}, got ${reactVersion}`);
      }
      // Wait for uPlot chart canvas decoded from Parquet
      try {
        await page.locator('.uplot canvas').first().waitFor({ state: 'visible', timeout: 60_000 });
      } catch (err) {
        const text = await page
          .locator('body')
          .innerText()
          .catch(() => '');
        throw new Error(
          `Dataset scenario did not render .uplot canvas (errors=${JSON.stringify(errors)}, body=${JSON.stringify(text.slice(0, 400))})`,
          { cause: err },
        );
      }
      await page.waitForTimeout(1000);
      if (errors.length > 0) {
        throw new Error(`Dataset scenario had page errors:\n${errors.join('\n')}`);
      }
      console.log(
        `[test-lib-compat] dataset scenario passed (React ${reactVersion}, range 206 count=${server.getRange206Count()})`,
      );
      await page.close();
    }

    // 2. 60x effect-chained <LeRobotViewer> remounts
    {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      const errors = [];
      page.on('pageerror', (err) => errors.push(err.message));
      await page.goto(`${server.url}/?mode=remount`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(
        () =>
          document.querySelector('[data-testid="remount-step"]')?.getAttribute('data-step') ===
          '60',
        undefined,
        { timeout: 30_000 },
      );
      if (errors.length > 0) {
        throw new Error(`60x remount scenario had page errors:\n${errors.join('\n')}`);
      }
      console.log('[test-lib-compat] 60x remount scenario passed');
      await page.close();
    }

    // 3. 60x React 19.2+ <Activity> hide/show cycles
    {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
      const errors = [];
      page.on('pageerror', (err) => errors.push(err.message));
      await page.goto(`${server.url}/?mode=activity`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(
        () => {
          const val = document
            .querySelector('[data-testid="activity-cycle"]')
            ?.getAttribute('data-cycle');
          return val === '60' || val === 'unsupported';
        },
        undefined,
        { timeout: 30_000 },
      );
      const cycleVal = await page
        .locator('[data-testid="activity-cycle"]')
        .getAttribute('data-cycle');
      if (cycleVal !== '60') {
        throw new Error(`Expected React 19.2+ Activity 60 cycles, got "${cycleVal}"`);
      }
      if (errors.length > 0) {
        throw new Error(`60x Activity scenario had page errors:\n${errors.join('\n')}`);
      }
      console.log('[test-lib-compat] 60x <Activity> hide/show scenario passed');
      await page.close();
    }
  } finally {
    await browser.close();
    await server.close();
  }
} finally {
  if (hostDir) fs.rmSync(hostDir, { recursive: true, force: true });
  if (tempEnvDir) fs.rmSync(tempEnvDir, { recursive: true, force: true });
}
