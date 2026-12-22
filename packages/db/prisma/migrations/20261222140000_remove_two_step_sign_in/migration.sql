-- Two-step sign-in was removed: drop its tables and columns.
DROP TABLE "LoginChallenge";
DROP TABLE "MfaRecoveryCode";
ALTER TABLE "User" DROP COLUMN "mfaSecret",
DROP COLUMN "mfaPendingSecret",
DROP COLUMN "mfaEnabledAt",
DROP COLUMN "mfaLastUsedStep";
