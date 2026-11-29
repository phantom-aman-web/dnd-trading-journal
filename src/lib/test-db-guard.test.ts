import { describe, it, expect } from "bun:test";
import {
  assertAccountOwnedBySyntheticUser,
  assertApiE2eHarnessSafeToRun,
  assertDemoGeneratorSafeToRun,
  assertIsolatedTestDatabase,
  assertSeedTestUser,
  assertSyntheticTradeFixtures,
  buildValidatedChildTestEnv,
  isDbDependentTestFile,
  parseDotEnvContent,
  resolveExplicitSyntheticSeedEmail,
  validateLocalTestAppOrigin,
  validateTestDatabaseEnv,
  SHARED_SUPABASE_PROJECT_REF,
  SHARED_SUPABASE_POOLER_HOST,
  type AccountLookupClient,
  type SeedUserLookupClient,
  type SentinelUserClient,
} from "./test-db-guard";

function makeClient(countOrError: number | Error): SentinelUserClient {
  return {
    user: {
      count: async () => {
        if (countOrError instanceof Error) {
          throw countOrError;
        }
        return countOrError;
      },
    },
  };
}

function makeSeedClient(options: {
  sentinelCount?: number;
  userResult?: { id: string; email: string; name: string | null } | null;
  onFindFirst?: () => void;
}): SeedUserLookupClient & { user: { findFirst?: () => Promise<never> } } {
  return {
    user: {
      count: async () => options.sentinelCount ?? 0,
      findUnique: async () => options.userResult ?? null,
      findFirst: async () => {
        options.onFindFirst?.();
        throw new Error("findFirst must never be called");
      },
    },
  };
}

function makeAccountClient(options: {
  sentinelCount?: number;
  userResult?: { id: string; email: string; name: string | null } | null;
  accountResult?: { id: string; userId: string; name: string } | null;
}): AccountLookupClient {
  return {
    user: {
      count: async () => options.sentinelCount ?? 0,
      findUnique: async () => options.userResult ?? null,
    },
    tradingAccount: {
      findUnique: async () => options.accountResult ?? null,
    },
  };
}

describe("test-db-guard", () => {
  const validLocalEnv = {
    ALPHAPIPS_ISOLATED_TEST_DB: "true",
    DATABASE_URL: "postgresql://postgres:pass@127.0.0.1:5432/alphapips_test",
  };

  it("1. fails closed when ALPHAPIPS_ISOLATED_TEST_DB is missing even if NODE_ENV=test", () => {
    expect(() =>
      validateTestDatabaseEnv({
        NODE_ENV: "test",
        DATABASE_URL: "postgresql://postgres:pass@localhost:5432/alphapips_test",
      })
    ).toThrow(/ALPHAPIPS_ISOLATED_TEST_DB/);
  });

  it("2-4. fails closed when shared Supabase project ref appears in DATABASE_URL, DIRECT_URL, PROJECT_URL, or SUPABASE_PROJECT_URL", () => {
    expect(() =>
      validateTestDatabaseEnv({
        ALPHAPIPS_ISOLATED_TEST_DB: "true",
        DATABASE_URL: `postgresql://postgres.${SHARED_SUPABASE_PROJECT_REF}:secret@${SHARED_SUPABASE_POOLER_HOST}:6543/postgres`,
      })
    ).toThrow(/shared Supabase project reference/);

    expect(() =>
      validateTestDatabaseEnv({
        ALPHAPIPS_ISOLATED_TEST_DB: "true",
        DATABASE_URL: "postgresql://postgres:pass@localhost:5432/alphapips_test",
        DIRECT_URL: `postgresql://postgres:secret@db.${SHARED_SUPABASE_PROJECT_REF}.supabase.co:5432/postgres`,
      })
    ).toThrow(/shared Supabase project reference/);

    expect(() =>
      validateTestDatabaseEnv({
        ALPHAPIPS_ISOLATED_TEST_DB: "true",
        DATABASE_URL: "postgresql://postgres:pass@localhost:5432/alphapips_test",
        PROJECT_URL: `https://${SHARED_SUPABASE_PROJECT_REF}.supabase.co/`,
      })
    ).toThrow(/shared Supabase project reference/);
  });

  it("5-6. fails closed on missing/mismatched test project ref or invalid database identity", () => {
    expect(() =>
      validateTestDatabaseEnv({
        ALPHAPIPS_ISOLATED_TEST_DB: "true",
        DATABASE_URL: `postgresql://postgres:pass@${SHARED_SUPABASE_POOLER_HOST}:6543/alphapips_test`,
        ALPHAPIPS_TEST_DB_HOST: SHARED_SUPABASE_POOLER_HOST,
      })
    ).toThrow(/not positively identified/);

    expect(() =>
      validateTestDatabaseEnv({
        ALPHAPIPS_ISOLATED_TEST_DB: "true",
        DATABASE_URL: `postgresql://postgres.otherbranch123:pass@${SHARED_SUPABASE_POOLER_HOST}:6543/postgres`,
        ALPHAPIPS_TEST_PROJECT_REF: "expectedbranch999",
      })
    ).toThrow(/does not match ALPHAPIPS_TEST_PROJECT_REF/);

    expect(() =>
      validateTestDatabaseEnv({
        ALPHAPIPS_ISOLATED_TEST_DB: "true",
        DATABASE_URL: "file:./dev.db",
      })
    ).toThrow(/must use postgresql:\/\/ or postgres:\/\//);
  });

  it("7-8. fails closed on missing schema (P2021) or database connection failure (P1001)", async () => {
    const unprovisionedErr = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:5432"), {
      code: "P1001",
    });
    await expect(assertIsolatedTestDatabase(makeClient(unprovisionedErr), validLocalEnv)).rejects.toThrow(
      /not provisioned or unreachable/
    );

    const missingSchemaErr = Object.assign(
      new Error("The table `public.User` does not exist in the current database."),
      { code: "P2021" }
    );
    await expect(assertIsolatedTestDatabase(makeClient(missingSchemaErr), validLocalEnv)).rejects.toThrow(
      /schema is missing/
    );

    await expect(assertIsolatedTestDatabase(makeClient(2), validLocalEnv)).rejects.toThrow(
      /sentinel user/
    );
  });

  it("9-10. rejects missing synthetic user, protected user identity, and never calls findFirst()", async () => {
    expect(() => resolveExplicitSyntheticSeedEmail([], validLocalEnv)).toThrow(
      /no explicit synthetic test user specified/
    );

    expect(() =>
      resolveExplicitSyntheticSeedEmail(["--user-email=phantom@aman.com"], validLocalEnv)
    ).toThrow(/protected\/shared account email/);

    expect(() =>
      resolveExplicitSyntheticSeedEmail(["--user-email=test@gmail.com"], validLocalEnv)
    ).toThrow(/protected\/shared account email/);

    let findFirstCalled = false;
    const missingUserClient = makeSeedClient({
      sentinelCount: 0,
      userResult: null,
      onFindFirst: () => {
        findFirstCalled = true;
      },
    });

    await expect(
      assertSeedTestUser(
        missingUserClient,
        ["--user-email=seed_trader_1@alphapips-test.internal"],
        validLocalEnv
      )
    ).rejects.toThrow(/arbitrary user fallback is disabled/);
    expect(findFirstCalled).toBe(false);
  });

  it("11. rejects hardcoded account targeting, foreign account ownership, and non-synthetic trades", async () => {
    const client = makeAccountClient({
      sentinelCount: 0,
      userResult: { id: "syn_u1", email: "qa_user@alphapips-test.internal", name: "QA" },
      accountResult: { id: "acc_other", userId: "real_user_99", name: "Foreign" },
    });

    await expect(
      assertAccountOwnedBySyntheticUser(
        client,
        ["--user-email=qa_user@alphapips-test.internal"],
        validLocalEnv
      )
    ).rejects.toThrow(/hardcoded account IDs are disabled/);

    await expect(
      assertAccountOwnedBySyntheticUser(
        client,
        ["--user-email=qa_user@alphapips-test.internal", "--account-id=acc_other"],
        validLocalEnv
      )
    ).rejects.toThrow(/does not belong to synthetic user/);

    expect(() => assertSyntheticTradeFixtures([])).toThrow(/no target synthetic trades/);
    expect(() =>
      assertSyntheticTradeFixtures([{ id: "t_real", tagsJson: '["london"]', notes: "Real trade" }])
    ).toThrow(/not explicitly identified as a synthetic fixture/);
  });

  it("12. rejects production application URLs and unverified local application environments", () => {
    expect(() =>
      validateLocalTestAppOrigin(["--app-url=https://alphapips.io"], validLocalEnv)
    ).toThrow(/http:\/\/ local test server/);

    expect(() =>
      validateLocalTestAppOrigin(["--app-url=http://prod.internal:3000"], validLocalEnv)
    ).toThrow(/not an approved local test server/);

    expect(() =>
      assertDemoGeneratorSafeToRun(
        ["--app-url=http://127.0.0.1:3000", "--user-email=qa_user@alphapips-test.internal"],
        validLocalEnv
      )
    ).toThrow(/demo-generator-disabled/);

    expect(() =>
      assertApiE2eHarnessSafeToRun(
        ["--app-url=http://127.0.0.1:3000", "--user-email=trader@alphapips.io"],
        validLocalEnv
      )
    ).toThrow(/protected\/shared account email/);

    expect(() =>
      assertApiE2eHarnessSafeToRun(
        ["--app-url=http://127.0.0.1:3000", "--user-email=qa_user@alphapips-test.internal"],
        validLocalEnv
      )
    ).toThrow(/api-e2e-disabled/);
  });

  it("13. child test runner env builder rejects .env fallback and accepts explicit isolated overrides", () => {
    expect(() =>
      buildValidatedChildTestEnv({
        DATABASE_URL: `postgresql://postgres.${SHARED_SUPABASE_PROJECT_REF}:secret@${SHARED_SUPABASE_POOLER_HOST}:6543/postgres`,
      })
    ).toThrow(/ALPHAPIPS_ISOLATED_TEST_DB/);

    const parsedOverrides = parseDotEnvContent(`
      ALPHAPIPS_ISOLATED_TEST_DB=true
      ALPHAPIPS_TEST_PROJECT_REF=isolatedbranch01
      PROJECT_URL=https://isolatedbranch01.supabase.co
      DATABASE_URL="postgresql://postgres.isolatedbranch01:pass@${SHARED_SUPABASE_POOLER_HOST}:6543/postgres"
      DIRECT_URL="postgresql://postgres:pass@db.isolatedbranch01.supabase.co:5432/postgres"
    `);

    const { validation } = buildValidatedChildTestEnv(
      {
        DATABASE_URL: `postgresql://postgres.${SHARED_SUPABASE_PROJECT_REF}:secret@${SHARED_SUPABASE_POOLER_HOST}:6543/postgres`,
      },
      parsedOverrides
    );

    expect(validation.projectRef).toBe("isolatedbranch01");
    expect(isDbDependentTestFile("src/lib/telegram/webhook.test.ts")).toBe(true);
    expect(isDbDependentTestFile("src/lib/financial-engine.test.ts")).toBe(false);
  });
});
