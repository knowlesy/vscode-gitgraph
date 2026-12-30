// Which version has which letter. A letter is a slot, 0 to 3 for A to D, and a version keeps it until it is removed.
// The page loads this, and so do the tests.
'use strict';
const picks = (() => {
  const NOW = 'working-tree';
  const chosen = slots => slots.filter(Boolean);
  /** The base stays with its version. Without it, the lowest letter left is the base. */
  const settle = (slots, base) => ({ slots, base: slots.includes(base) ? base : chosen(slots)[0] ?? null });

  /** A version and the one before it, older first. `versions` are newest first. */
  function pair(versions, i) {
    const before = versions.findIndex(v => v.hash === versions[i].parents[0]), next = before < 0 ? i + 1 : before;
    return next < versions.length ? [versions[next].hash, versions[i].hash] : [versions[i].hash];
  }
  /** A new comparison: the letters start again from A, which is the base. */
  const start = hashes => settle([0, 1, 2, 3].map(slot => hashes[slot] ?? null), hashes[0]);

  /** The version takes the first free letter. Null when there is none. */
  function add({ slots, base }, hash) {
    if (slots.includes(hash)) { return settle(slots, base); }
    const free = slots.indexOf(null);
    return free < 0 ? null : settle(slots.map((other, slot) => (slot === free ? hash : other)), base);
  }
  const remove = ({ slots, base }, hash) => settle(slots.map(other => (other === hash ? null : other)), base);

  /** Every version moves one row, keeping its letter. `by` is 1 for older. Null when one would leave the list. */
  function step({ slots, base }, versions, by) {
    const at = slots.map(hash => hash && versions.findIndex(v => v.hash === hash) + by);
    if (!chosen(slots).length || at.some(i => i !== null && (i < 0 || i >= versions.length))) { return null; }
    return { slots: at.map(i => (i === null ? null : versions[i].hash)), base: versions[at[slots.indexOf(base)]].hash };
  }

  /**
   * After the list of versions changed. `fresh` says that nothing chosen is left, so this is a new comparison.
   * `opening` lasts until the user chooses, and lets a lone version get a second one once there is one.
   */
  function refresh({ slots, base }, versions, opening) {
    const has = hash => versions.some(v => v.hash === hash), newest = versions[0].hash;
    // Without uncommitted changes the file is as it is in the newest commit, so that takes the place of the top row.
    const gone = !has(NOW);
    const kept = slots.map(hash => (hash === NOW && gone ? (slots.includes(newest) ? null : newest) : hash && has(hash) ? hash : null));
    if (!chosen(kept).length) { return { ...start(pair(versions, 0)), fresh: true }; }
    let next = settle(kept, base === NOW && gone ? newest : base);
    if (chosen(kept).length === 1 && (opening || chosen(slots).length > 1)) {
      const i = versions.findIndex(v => v.hash === chosen(kept)[0]);
      const other = [...pair(versions, i), versions[i - 1]?.hash].find(hash => hash && !kept.includes(hash));
      if (other) { next = add(next, other); }
    }
    return { ...next, fresh: false };
  }

  return { chosen, pair, start, add, remove, step, refresh };
})();
if (typeof module !== 'undefined') { module.exports = picks; }
