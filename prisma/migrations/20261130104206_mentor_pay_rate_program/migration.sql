-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_MentorPayRate" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "mentorId" TEXT NOT NULL,
    "centsPerHour" INTEGER NOT NULL,
    "effectiveFrom" DATETIME NOT NULL,
    "programId" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MentorPayRate_mentorId_fkey" FOREIGN KEY ("mentorId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "MentorPayRate_programId_fkey" FOREIGN KEY ("programId") REFERENCES "Program" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "MentorPayRate_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
INSERT INTO "new_MentorPayRate" ("centsPerHour", "createdAt", "createdById", "effectiveFrom", "id", "mentorId") SELECT "centsPerHour", "createdAt", "createdById", "effectiveFrom", "id", "mentorId" FROM "MentorPayRate";
DROP TABLE "MentorPayRate";
ALTER TABLE "new_MentorPayRate" RENAME TO "MentorPayRate";
CREATE INDEX "MentorPayRate_mentorId_effectiveFrom_idx" ON "MentorPayRate"("mentorId", "effectiveFrom");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
