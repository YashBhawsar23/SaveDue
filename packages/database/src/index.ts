export {
  OwnerDatabaseIdentityError,
  assertCompatibleManagedDatabaseTargets,
  assertSafeTestDatabaseUrl,
  assertSameTestDatabaseTarget,
  getDatabaseNameFromUrl,
  isLoopbackHost,
  isSameDatabaseTarget,
  loadDatabasePoolBounds,
  loadDatabaseRuntimeConfig,
  loadMigrationDatabaseUrl,
  loadOwnerDatabaseConfig,
  loadTestDatabaseConfig,
  loadTestMigrationDatabaseUrl,
  loadTestOwnerDatabaseConfig,
  loadTestWorkerDatabaseConfig,
  loadWorkerDatabaseConfig,
  normalizeHost,
  normalizeManagedHostRoot,
  parseEffectiveConnectionTarget,
  redactDatabaseUrl,
  validateProductionDatabaseUrl,
  verifyConnectedDatabaseIdentity,
  verifyOwnerDatabaseConnection,
  type ConnectedDatabaseIdentity,
  type DatabasePoolBounds,
  type DatabaseRuntimeConfig,
  type EffectiveConnectionTarget,
  type ExpectedOwnerDatabaseIdentity,
  type PgTlsOptions,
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
  findResetVerificationOwner,
  getCredentialPasswordHash,
  getUserProfileById,
  hashResetTokenIdentifier,
  listActiveUserSessions,
  markSessionUpdated,
  rehashCredentialPasswordIfMatches,
  resetCredentialPasswordTransactionally,
  revokeAllUserSessions,
  revokeOtherUserSessions,
  revokeUserSessionById,
  updateUserDisplayName,
  type ResetPasswordResult,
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
  computeSearchContextFingerprint,
  createResource,
  decodeDictionaryCursor,
  decodeReminderCursor,
  decodeResourceCursor,
  deleteResource,
  encodeReminderCursor,
  encodeResourceCursor,
  getResourceById,
  listResources,
  updateResource,
  type CreateResourceInput,
  type CreateResourceResult,
  type DecodedDictionaryCursor,
  type DecodedReminderCursor,
  type DecodedResourceCursor,
  type EncodeResourceCursorInput,
  type ListResourcesInput,
  type ListResourcesResult,
  type ResourceLifecycleStatus,
  type ResourceProcessingLifecycleStatus,
  type ResourceProgressStatus,
  type ResourceRecord,
  type SearchContextFingerprintInput,
  type UpdateResourceInput,
  type UpdateResourceResult,
} from "./resources-repo.js";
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

export * from "./organisation-repo.js";
export * from "./jobs-repo.js";
export * from "./extractions-repo.js";
export * from "./enrichments-repo.js";
export * from "./reminders-repo.js";
export * from "./notifications-repo.js";
export * from "./dashboard-repo.js";
export * from "./related-resources-repo.js";
export * from "./owner-repo.js";
