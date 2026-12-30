// Resolve the two connector packages that this bridge reuses.
//
// The plugin ships its own complete dependency tree under `<plugin>/node_modules`
// (the connectors plus every DSH peer they import), so the bridge does not
// depend on DeepSeek Harness being installed. Nothing here falls back to a DSH
// profile: if the vendored tree is missing, that is reported as an error.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function loadConnector(name) {
  const file = path.join(PLUGIN_ROOT, 'node_modules', name, 'lib', 'index.js');
  if (!fs.existsSync(file)) {
    throw new Error(`插件依赖缺少 ${name}（期望 ${file}）；请先在插件目录执行 npm install --omit=dev`);
  }
  return import(pathToFileURL(file).href);
}
