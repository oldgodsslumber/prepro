// Moves projects from prepro/state (one array) to prepro/projects/<id> (one key
// each, with an `order` number), the layout projects-sync.js reads and writes.
//
//   node scripts/migrate-projects.mjs build  <prepro-backup.json> <out.json>
//       Check every id and write the prepro/projects node to out.json.
//   node scripts/migrate-projects.mjs verify <prepro-backup.json> <projects-readback.json>
//       Compare what the database now holds with the backup: same projects,
//       same contents (apart from `order`), same order. Exit 1 on any difference.
//   node scripts/migrate-projects.mjs reverse <projects-readback.json> <out.json>
//       Rollback: build a prepro/state value ({projects:[...]}) from prepro/projects.
//
// The database work itself is done with the Firebase CLI (see docs/plan-copilot-mcp.md,
// "The switch"); this script only builds and checks the data, so it never writes
// to the live database.

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const ctx = { window: {}, console, Set, Object, JSON, Array, String, Number, isFinite };
vm.createContext(ctx);
vm.runInContext(readFileSync(join(here, '..', 'projects-sync.js'), 'utf8'), ctx);
const S = ctx.window.PPSync;

const [cmd, a, b] = process.argv.slice(2);
const read = f => JSON.parse(readFileSync(f, 'utf8'));
const fail = msg => { console.error('FAIL: ' + msg); process.exit(1); };
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);

function stateProjects(backup) {
  const st = backup.state || (backup.prepro && backup.prepro.state);
  if (!st || !Array.isArray(st.projects)) fail('no state.projects array in ' + a);
  return st.projects;
}

if (cmd === 'build') {
  const list = stateProjects(read(a));
  const out = {}, bad = [];
  list.forEach((p, i) => {
    if (!isObj(p)) { bad.push(`#${i}: not an object`); return; }
    if (!S.validId(p.id)) { bad.push(`#${i}: id ${JSON.stringify(p.id)} can't be a database key`); return; }
    if (out[p.id]) { bad.push(`#${i}: duplicate id ${p.id}`); return; }
    out[p.id] = JSON.parse(S.canon(Object.assign({}, p, { order: i + 1 })));
  });
  if (bad.length) fail('stopping, nothing written:\n  ' + bad.join('\n  '));
  writeFileSync(b, JSON.stringify(out));
  console.log(`built ${Object.keys(out).length} projects (${JSON.stringify(out).length.toLocaleString()} bytes) -> ${b}`);
} else if (cmd === 'verify') {
  const list = stateProjects(read(a));
  const node = read(b) || {};
  const ids = Object.keys(node);
  if (ids.length !== list.length) fail(`count: backup ${list.length}, database ${ids.length}`);
  const ordered = S.sortByOrder(ids.map(id => node[id]));
  let diffs = 0;
  list.forEach((p, i) => {
    const got = ordered[i];
    if (!got || got.id !== p.id) { diffs++; console.error(`position ${i}: backup ${p.id}, database ${got && got.id}`); return; }
    if (got.order !== i + 1) { diffs++; console.error(`${p.id}: order ${got.order}, expected ${i + 1}`); }
    const g = Object.assign({}, got); delete g.order;
    if (S.canon(g) !== S.canon(p)) { diffs++; console.error(`${p.id}: contents differ`); }
    if (node[p.id] !== got) { diffs++; console.error(`${p.id}: stored under key that isn't its id`); }
  });
  if (diffs) fail(diffs + ' difference(s)');
  const tasks = list.reduce((n, p) => n + (p.tasks || []).length, 0);
  const notes = list.reduce((n, p) => n + (p.notes || []).length, 0);
  console.log(`verified: ${list.length} projects, ${tasks} tasks, ${notes} notes, identical contents and order`);
} else if (cmd === 'reverse') {
  const node = read(a) || {};
  const projects = S.sortByOrder(Object.keys(node).map(id => node[id]));
  writeFileSync(b, JSON.stringify({ projects }));
  console.log(`built prepro/state with ${projects.length} projects -> ${b}`);
} else {
  console.error('usage: node scripts/migrate-projects.mjs build|verify|reverse <in> <out>');
  process.exit(1);
}
