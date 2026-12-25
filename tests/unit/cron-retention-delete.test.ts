import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import { deleteScanJobsByIds } from "@launchlens/database";

const dialect = new PgDialect();

const UUID_1 = "11111111-1111-4111-8111-111111111111";
const UUID_2 = "22222222-2222-4222-8222-222222222222";
const UUID_3 = "33333333-3333-4333-8333-333333333333";

function createFakeDb(existingIds: string[]) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  let deleteCalls = 0;

  const db = {
    delete() {
      deleteCalls += 1;
      return {
        where(condition: unknown) {
          const compiled = dialect.sqlToQuery(condition as Parameters<PgDialect["sqlToQuery"]>[0]);
          queries.push(compiled);
          return {
            async returning() {
              const matched = existingIds.filter((id) => compiled.params.includes(id));
              return matched.map((id) => ({ id }));
            },
          };
        },
      };
    },
  };

  return {
    db: db as unknown as Parameters<typeof deleteScanJobsByIds>[1],
    queries,
    getDeleteCalls: () => deleteCalls,
  };
}

describe("deleteScanJobsByIds — PostgreSQL UUID membership deletion regression", () => {
  it("A. returns 0 without executing DELETE when given an empty array", async () => {
    const fake = createFakeDb([UUID_1]);
    const deleted = await deleteScanJobsByIds([], fake.db);
    assert.equal(deleted, 0);
    assert.equal(fake.getDeleteCalls(), 0);
    assert.equal(fake.queries.length, 0);
  });

  it("B. deletes a single UUID using parameterized IN predicate and returns 1", async () => {
    const fake = createFakeDb([UUID_1, UUID_2]);
    const deleted = await deleteScanJobsByIds([UUID_1], fake.db);
    assert.equal(deleted, 1);
    assert.equal(fake.getDeleteCalls(), 1);
    assert.equal(fake.queries.length, 1);
    assert.doesNotMatch(fake.queries[0]!.sql, /ANY\s*\(/i);
    assert.match(fake.queries[0]!.sql, /\bin\b/i);
    assert.deepEqual(fake.queries[0]!.params, [UUID_1]);
  });

  it("C. deletes multiple UUIDs using parameterized membership query and returns actual count", async () => {
    const fake = createFakeDb([UUID_1, UUID_2, UUID_3]);
    const deleted = await deleteScanJobsByIds([UUID_1, UUID_3], fake.db);
    assert.equal(deleted, 2);
    assert.equal(fake.getDeleteCalls(), 1);
    assert.doesNotMatch(fake.queries[0]!.sql, /ANY\s*\(/i);
    assert.match(fake.queries[0]!.sql, /\bin\s*\(\$1,\s*\$2\)/i);
    assert.deepEqual(fake.queries[0]!.params, [UUID_1, UUID_3]);
  });

  it("D. returns 0 without throwing when given valid UUIDs that do not exist", async () => {
    const fake = createFakeDb([UUID_1]);
    const deleted = await deleteScanJobsByIds([UUID_2, UUID_3], fake.db);
    assert.equal(deleted, 0);
    assert.equal(fake.getDeleteCalls(), 1);
    assert.deepEqual(fake.queries[0]!.params, [UUID_2, UUID_3]);
  });

  it("E. keeps UUID inputs parameterized and never interpolates them into raw SQL", async () => {
    const fake = createFakeDb([]);
    await deleteScanJobsByIds([UUID_1, UUID_2], fake.db);
    assert.equal(fake.queries.length, 1);
    assert.ok(!fake.queries[0]!.sql.includes(UUID_1));
    assert.ok(!fake.queries[0]!.sql.includes(UUID_2));
    assert.deepEqual(fake.queries[0]!.params, [UUID_1, UUID_2]);
  });
});
