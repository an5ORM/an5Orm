const assert = require('node:assert/strict');
const { test: nodeTest } = require('node:test');
let DatabaseSync;
try { ({ DatabaseSync } = require('node:sqlite')); } catch (error) {
  if (error.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw error;
}
const test = (name, fn) => nodeTest(name, { skip: !DatabaseSync && 'SQLite regression tests require Node.js 22.13+' }, fn);
const { parseWhere, buildOrderBy } = require('../dist/sql-utils.js');

for (const [name, where, expected] of [
  ['empty OR matches no rows', { OR: [] }, []],
  ['OR containing an empty condition matches all rows', { OR: [{}, { id: 1 }] }, [1, 2, 3]],
  ['NOT an empty condition matches no rows', { NOT: {} }, []],
  ['empty NOT array matches all rows', { NOT: [] }, [1, 2, 3]],
  ['NOT array excludes each condition', { NOT: [{ id: 1 }, { id: 2 }] }, [3]],
  ['optional undefined filter is omitted', { id: undefined }, [1, 2, 3]],
]) {
  test(name, () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec('CREATE TABLE users (id INTEGER); INSERT INTO users VALUES (1), (2), (3)');
      const params = {};
      const sql = parseWhere('User', where, params);
      assert.deepEqual(db.prepare(`SELECT id FROM users${sql ? ` WHERE ${sql}` : ''} ORDER BY id`).all(params).map(row => row.id), expected);
    } finally { db.close(); }
  });
}

test('NULL-safe in/notIn, NOT wrapping, and mode insensitive execute accurately', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE items (id INTEGER, tag TEXT);
      INSERT INTO items VALUES (1, 'VIP'), (2, NULL), (3, '100%_!x'), (4, 'regular');
    `);
    const run = (where) => {
      const params = {};
      const sql = parseWhere('Item', where, params);
      return db.prepare(`SELECT id FROM items${sql ? ` WHERE ${sql}` : ''} ORDER BY id`).all(params).map(r => r.id);
    };
    assert.deepEqual(run({ tag: { in: [] } }), []);
    assert.deepEqual(run({ tag: { notIn: [] } }), [1, 2, 3, 4]);
    assert.deepEqual(run({ tag: { in: ['vip', null], mode: 'insensitive' } }), [1, 2]);
    assert.deepEqual(run({ tag: { notIn: ['vip', null], mode: 'insensitive' } }), [3, 4]);
    assert.deepEqual(run({ tag: { in: [null] } }), [2]);
    assert.deepEqual(run({ tag: { notIn: [null] } }), [1, 3, 4]);
    assert.deepEqual(run({ tag: { not: { in: ['vip', null] }, mode: 'insensitive' } }), [3, 4]);
    assert.deepEqual(run({ tag: { not: { notIn: ['vip', null] }, mode: 'insensitive' } }), [1, 2]);
    assert.deepEqual(run({ tag: { contains: '100%_!x' } }), [3]);
    assert.deepEqual(run({ tag: { startsWith: '100%_' } }), [3]);
    assert.deepEqual(run({ tag: { endsWith: '_!x' } }), [3]);
  } finally {
    db.close();
  }
});

test('parseWhere escapes SQL Server LIKE wildcards and buildOrderBy supports SortOrderInput', () => {
  const params = {};
  const sql = parseWhere('Item', { code: { startsWith: '[a_b]%' } }, params);
  assert.equal(sql, "[code] LIKE @code_startsWith ESCAPE '!'");
  assert.equal(params.code_startsWith, '![a!_b]!%%');

  assert.equal(
    buildOrderBy({ score: { sort: 'desc', nulls: 'last' } }),
    ' ORDER BY CASE WHEN [score] IS NULL THEN 1 ELSE 0 END ASC, [score] DESC',
  );
  assert.equal(
    buildOrderBy({ score: { sort: 'asc', nulls: 'first' } }),
    ' ORDER BY CASE WHEN [score] IS NULL THEN 0 ELSE 1 END ASC, [score] ASC',
  );
  assert.equal(buildOrderBy({ score: { sort: 'desc', nulls: null } }), ' ORDER BY [score] DESC');
  assert.throws(() => buildOrderBy({ score: { sort: 'asc', nulls: 'middle' } }), /Invalid orderBy nulls option/);
});
