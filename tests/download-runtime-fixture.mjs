import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const source = readFileSync(new URL('../entry/src/main/ets/download/DownloadRuntime.ets', import.meta.url), 'utf8');
const module = new vm.Script(stripTypeScriptTypes(source.replace(/^import .+;$/gm, '')
  .replace(/^export /gm, '') + '\ndownloadRuntime;'));

// One module instance per simulated app process, shared by its routed pages.
export function createDownloadRuntime() {
  return module.runInNewContext();
}
