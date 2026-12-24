-- AlterTable
-- Every mentor there is today keeps the access they have.
ALTER TABLE "User" ADD COLUMN "mentorAccess" TEXT NOT NULL DEFAULT 'GENERAL';

-- CreateTable
CREATE TABLE "MentorAccessRule" (
    "level" TEXT NOT NULL PRIMARY KEY,
    "programStudents" BOOLEAN NOT NULL,
    "applications" BOOLEAN NOT NULL,
    "studentTasks" BOOLEAN NOT NULL,
    "exchanges" BOOLEAN NOT NULL,
    "updatedAt" DATETIME NOT NULL
);
