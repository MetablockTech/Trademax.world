/**
 * Reading and running mobile app source (TypeScript) from a plain `node` test.
 *
 * Several backend tests check a contract whose other side is the mobile app:
 * the alert vocabulary, the chart's indicators, the close-reason labels. The
 * app is TypeScript and these tests run without a build step, so the types are
 * stripped with Node's own `module.stripTypeScriptTypes` (Node >= 22.13) and
 * the result is imported from a data: URL. Nothing is written to disk.
 *
 *   importMobile('utils/alertSpec.ts')   the module's exports. Relative
 *                                        imports (`./trend`) are followed;
 *                                        `import type` lines vanish with the
 *                                        types. Anything else (`@/...`, a
 *                                        package) is refused: lift the
 *                                        snippet instead.
 *   readMobile('api/wallet.api.ts')      the source text, LF line endings.
 *   stripTypes(code)                     a lifted TypeScript snippet as JS.
 */
const fs = require('fs');
const path = require('path');
const Module = require('module');

const MOBILE_SRC = path.join(__dirname, '..', '..', '..', 'mobile', 'src');

const readMobile = (rel) => fs.readFileSync(path.join(MOBILE_SRC, rel), 'utf8').replace(/\r\n/g, '\n');

function stripTypes(code) {
  if (typeof Module.stripTypeScriptTypes !== 'function') {
    throw new Error('reading mobile/src needs Node >= 22.13 (module.stripTypeScriptTypes)');
  }
  // The API is flagged experimental; its one-time warning is noise in a test run.
  const emit = process.emitWarning;
  process.emitWarning = (warning, ...rest) => {
    if (String((warning && warning.message) || warning).includes('stripTypeScriptTypes')) return;
    emit.call(process, warning, ...rest);
  };
  try {
    return Module.stripTypeScriptTypes(code);
  } finally {
    process.emitWarning = emit;
  }
}

const resolveSibling = (from, spec) => {
  const base = path.join(path.dirname(from), spec);
  for (const file of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
    if (fs.existsSync(file) && fs.statSync(file).isFile()) return file;
  }
  throw new Error(`${path.relative(MOBILE_SRC, from)}: cannot resolve ${spec}`);
};

const urls = new Map();

/**
 * A line that names a module: `import …`, `export … from`, or the `} from`
 * closing a multi-line one. Comments and strings that merely contain the word
 * "from" are not.
 */
const MODULE_LINE = /^\s*(?:import\b|export\b[^'"]*\bfrom\b|\}\s*from\b)/;

/** A data: URL for one mobile module, its relative imports rewritten to theirs. */
function moduleUrl(file) {
  if (urls.has(file)) return urls.get(file);
  const code = stripTypes(fs.readFileSync(file, 'utf8'))
    .split('\n')
    .map((line) => (!MODULE_LINE.test(line) ? line : line.replace(/(['"])([^'"]+)\1/, (_, q, spec) => {
      if (!/^\.{1,2}\//.test(spec)) {
        throw new Error(`${path.relative(MOBILE_SRC, file)} imports ${spec}, which this loader does not follow; lift the snippet instead`);
      }
      return `'${moduleUrl(resolveSibling(file, spec))}'`;
    })))
    .join('\n');
  const url = `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
  urls.set(file, url);
  return url;
}

const importMobile = (rel) => import(moduleUrl(path.join(MOBILE_SRC, rel)));

module.exports = { MOBILE_SRC, readMobile, stripTypes, importMobile };
