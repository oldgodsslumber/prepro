/* ── PRE-PRO · PER-PROJECT STORAGE ─────────────────────────────────────────
 *
 * Projects live one per key at prepro/projects/<id>, not as one array at
 * prepro/state. Every page used to save the whole board (250+ projects,
 * ~650 KB) with one set(), so whichever save landed last won across the
 * *whole board*: two people editing different projects at the same moment
 * could lose one of the edits. Now a save writes only the projects that
 * changed, so two people only collide on the same project.
 *
 * The pages keep their in-memory `state.projects` array exactly as before.
 * This module sits between that array and the database:
 *
 *   PPSync.save(projects)          write the projects that differ from what the
 *                                  database last held, in one atomic update()
 *   PPSync.receive(node, local)    turn a prepro/projects snapshot into the
 *                                  array, reusing local objects that are equal
 *   PPSync.canon(value)            the value as Firebase would store it
 *
 * ORDER. The array order (the sidebar order) is kept in each project's
 * `order` number. Projects are inserted (splice), added (push) and moved, so
 * save() keeps the longest run of projects whose order is already increasing
 * and gives only the others new numbers between their neighbours. Moving or
 * inserting one project writes that one project.
 *
 * ECHOES. Firebase drops nulls, empty arrays and empty objects and returns
 * keys in its own order, so a project read back never equals the one written
 * byte for byte. canon() puts both in that shape before comparing, which is
 * how our own write echoing back is told from a teammate's edit, per project.
 *
 * Classic script; needs window._fb.update (auth.js, local-fb.js).
 * ─────────────────────────────────────────────────────────────────────────── */
'use strict';

(function () {
  var PATH = 'prepro/projects';
  // id -> canon() of the project as the database holds it (last read or written).
  var synced = Object.create(null);
  var started = false;

  function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }

  // Firebase's shape: no null/undefined, no empty arrays or objects, keys sorted.
  function shape(v) {
    if (Array.isArray(v)) {
      var a = [];
      for (var i = 0; i < v.length; i++) { var x = shape(v[i]); a.push(x === undefined ? null : x); }
      return a.length ? a : undefined;
    }
    if (isObj(v)) {
      var o = {}, any = false;
      Object.keys(v).sort().forEach(function (k) {
        var x = shape(v[k]);
        if (x !== undefined) { o[k] = x; any = true; }
      });
      return any ? o : undefined;
    }
    if (v === null || v === undefined) return undefined;
    if (typeof v === 'number' && !isFinite(v)) return undefined;
    if (typeof v === 'function') return undefined;
    return v;
  }
  function canon(v) { var s = shape(v); return s === undefined ? '' : JSON.stringify(s); }

  // Database keys can't hold these. Ids are UUIDs or base36, but an import
  // could carry anything, and a bad key would fail the whole save.
  function validId(id) { return typeof id === 'string' && id.length > 0 && id.length <= 700 && !/[.#$\[\]\/\x00-\x1f\x7f]/.test(id); }

  // ── order ──
  // Longest strictly increasing run of existing `order`s (O(n log n)), kept as is.
  function keepSet(projects) {
    var idx = [], tails = [], prev = new Array(projects.length);
    for (var i = 0; i < projects.length; i++) {
      var o = projects[i].order;
      if (typeof o !== 'number' || !isFinite(o)) continue;
      var lo = 0, hi = tails.length;
      while (lo < hi) { var mid = (lo + hi) >> 1; if (projects[tails[mid]].order < o) lo = mid + 1; else hi = mid; }
      prev[i] = lo > 0 ? tails[lo - 1] : -1;
      tails[lo] = i;
    }
    var keep = new Set();
    var k = tails.length ? tails[tails.length - 1] : -1;
    while (k !== undefined && k >= 0) { keep.add(k); k = prev[k]; }
    return keep;
  }

  // Give every project an order that increases along the array, changing as
  // few as possible. Returns true if any order changed.
  function assignOrder(projects) {
    var keep = keepSet(projects), changed = false, i = 0, n = projects.length;
    while (i < n) {
      if (keep.has(i)) { i++; continue; }
      var j = i; while (j < n && !keep.has(j)) j++;          // run [i, j) needs numbers
      var lo = i > 0 ? projects[i - 1].order : null;
      var hi = j < n ? projects[j].order : null;
      var k = j - i;
      for (var m = 0; m < k; m++) {
        var o = lo == null && hi == null ? (m + 1)
              : lo == null ? hi - (k - m)
              : hi == null ? lo + (m + 1)
              : lo + (hi - lo) * (m + 1) / (k + 1);
        if (projects[i + m].order !== o) { projects[i + m].order = o; changed = true; }
      }
      i = j;
    }
    // Repeated inserts at one spot eventually run out of room between two
    // numbers. Then renumber everything once (one big save, rare).
    for (var q = 1; q < n; q++) {
      if (!(projects[q].order > projects[q - 1].order)) {
        projects.forEach(function (p, ix) { p.order = ix + 1; });
        return true;
      }
    }
    return changed;
  }

  function sortByOrder(list) {
    return list.sort(function (a, b) {
      var ao = typeof a.order === 'number' ? a.order : Infinity, bo = typeof b.order === 'number' ? b.order : Infinity;
      return ao !== bo ? ao - bo : String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0;
    });
  }

  // ── save ──
  // Returns the ids written (deleted ones included), or null if nothing was sent.
  function save(projects) {
    var fb = window._fb;
    if (!fb || !fb.update) return null;
    if (!started) {
      // Saving before the first snapshot arrived would see every remote
      // project as deleted. The pages can't save before load today, but if one
      // ever does, refuse instead of wiping the board.
      console.error('PPSync.save before the first load — not saved');
      return null;
    }
    projects = (projects || []).filter(isObj);
    assignOrder(projects);
    var patch = {}, ids = [], seen = Object.create(null), bad = [];
    projects.forEach(function (p) {
      if (!validId(p.id)) { bad.push(p.id); return; }
      if (seen[p.id]) return;                 // a duplicate id would overwrite itself
      seen[p.id] = true;
      var c = canon(p);
      if (c !== synced[p.id]) { patch[PATH + '/' + p.id] = c ? JSON.parse(c) : null; ids.push(p.id); }
    });
    Object.keys(synced).forEach(function (id) {
      if (!seen[id]) { patch[PATH + '/' + id] = null; ids.push(id); }
    });
    if (bad.length) console.error('PPSync: projects with ids that cannot be saved were skipped:', bad);
    if (!ids.length) return [];
    // Record first: update() fires the local listeners synchronously, and the
    // echo must already compare equal when it does.
    var before = {};
    ids.forEach(function (id) {
      before[id] = synced[id];
      var v = patch[PATH + '/' + id];
      if (v == null) delete synced[id]; else synced[id] = canon(v);
    });
    try {
      fb.update(fb.ref(fb.db), patch).catch(function (err) {
        console.error('PPSync save failed:', err);
        // The database didn't take it: forget we think it did, so the next
        // save sends these projects again.
        ids.forEach(function (id) { if (before[id] === undefined) delete synced[id]; else synced[id] = before[id]; });
        if (typeof window.ppSaveFailed === 'function') window.ppSaveFailed(err);
      });
    } catch (err) {
      console.error('PPSync save (not written):', err);
      ids.forEach(function (id) { if (before[id] === undefined) delete synced[id]; else synced[id] = before[id]; });
      if (typeof window.ppSaveFailed === 'function') window.ppSaveFailed(err);
      return null;
    }
    return ids;
  }

  // ── receive ──
  // node: prepro/projects as read. local: the page's current array.
  // normalize(p) -> p (optional): the page's own clean-up of a raw project.
  // Returns { projects, changed, changedIds }.
  function receive(node, local, normalize) {
    started = true;
    var byId = Object.create(null);
    (local || []).forEach(function (p) { if (isObj(p) && p.id != null) byId[p.id] = p; });
    var next = [], changedIds = [], incoming = Object.create(null);
    if (isObj(node)) Object.keys(node).forEach(function (key) {
      var raw = node[key];
      if (!isObj(raw)) return;
      if (raw.id == null) raw.id = key;
      var c = canon(raw);
      incoming[raw.id] = c;
      var mine = byId[raw.id];
      if (mine && canon(mine) === c) { next.push(mine); return; }
      var p = normalize ? normalize(raw) : raw;
      if (!isObj(p)) return;
      next.push(p);
      changedIds.push(raw.id);
    });
    sortByOrder(next);
    (local || []).forEach(function (p) { if (isObj(p) && p.id != null && !(p.id in incoming)) changedIds.push(p.id); });
    synced = incoming;
    var sameOrder = next.length === (local || []).length && next.every(function (p, i) { return p === local[i]; });
    return { projects: next, changed: !sameOrder || changedIds.length > 0, changedIds: changedIds };
  }

  // For tests and the migration script.
  function reset() { synced = Object.create(null); started = false; }

  window.PPSync = {
    PATH: PATH, canon: canon, validId: validId,
    assignOrder: assignOrder, sortByOrder: sortByOrder,
    save: save, receive: receive, reset: reset
  };
})();
