export {
  assertSafeTestDatabaseUrl,
  assertSameTestDatabaseTarget,
  getDatabaseNameFromUrl,
  isLoopbackHost,
  isSameDatabaseTarget,
  loadDatabasePoolBounds,
  loadDatabaseRuntimeConfig,
  loadMigrationDatabaseUrl,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  normalizeHost,
  parseEffectiveConnectionTarget,
  redactDatabaseUrl,
  verifyConnectedDatabaseIdentity,
  type ConnectedDatabaseIdentity,
  type DatabasePoolBounds,
  type DatabaseRuntimeConfig,
  type EffectiveConnectionTarget,
  type VerifyIdentityOptions,
} from "./config.js";
export {
  awaitPendingReadinessChecks,
  checkDatabaseReadiness,
  type DatabaseReadinessResult,
  type ReadinessCheckOptions,
  type ReadinessFailureReason,
} from "./health.js";
export {
  DEFAULT_MIGRATIONS_DIR,
  MIGRATIONS_SCHEMA,
  MIGRATIONS_TABLE,
  getMigrationStatus,
  runMigrationsDown,
  runMigrationsUp,
  type MigrationOptions,
  type MigrationStatus,
} from "./migrations.js";
export { closeDatabasePool, createDatabasePool, type SafePoolErrorHandler } from "./pool.js";
export {
  changeCredentialPasswordTransactionally,
  cleanupExpiredAuthRecords,
  deleteResetVerificationsForUser,
  deleteUserAccountTransactionally,
  getCredentialPasswordHash,
  getUserProfileById,
  listActiveUserSessions,
  markSessionUpdated,
  rehashCredentialPasswordIfMatches,
  revokeAllUserSessions,
  revokeOtherUserSessions,
  revokeUserSessionById,
  updateUserDisplayName,
  type SafeSessionRecord,
  type SafeUserProfile,
  type SensitiveMutationResult,
} from "./accounts-repo.js";
export {
  buildRateLimitKey,
  checkAndIncrementRateLimit,
  cleanupExpiredRateLimits,
  type RateLimitDecision,
  type RateLimitRule,
} from "./rate-limit.js";
export {
  ensureUserPreferencesTx,
  getOrCreateUserPreferences,
  updateUserTimezone,
  type UserPreferencesRow,
} from "./user-preferences.js";
export {
  withTransaction,
  withUserTransaction,
  type TransactionClient,
  type WithTransactionOptions,
} from "./transactions.js";
