// Smoke test for an installed build, run against a throwaway profile, e.g. on macOS:
//   FOLIO_APP=/Applications/Folio.app/Contents/MacOS/Folio FOLIO_USER_DATA=.tmp/smoke-profile \
//   node scripts/cdp.mjs --script tests/ui-smoke.mjs
import {createRequire} from 'node:module';
const version=createRequire(import.meta.url)('../package.json').version;
import assert from 'node:assert/strict';
export default async function({evalJs,sleep}) {
 for(let i=0;i<100;i++){if(await evalJs('!!window.__folio?.editor?.editor'))break;await sleep(100);}
 assert.equal(await evalJs('!!window.__folio?.editor?.editor'),true,'editor and preload bridge initialize');
 assert.equal(await evalJs('typeof window.require'),'undefined');
 assert.equal(await evalJs('(async()=>{const info=await window.__folio.api.info();return info.version})()'),version);
 console.log('PASS packaged UI, preload bridge and editor initialize');
}
