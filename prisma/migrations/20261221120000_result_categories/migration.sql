-- Results for every program: the kinds of result a program records and lets its
-- students report, a result row that names its program, and the year a
-- university list's decisions are for.
-- AlterTable
ALTER TABLE "Program" ADD COLUMN "resultCategories" TEXT NOT NULL DEFAULT 'UNIVERSITY,EXAM,RESEARCH,EXTRACURRICULAR';
ALTER TABLE "Program" ADD COLUMN "studentResultCategories" TEXT NOT NULL DEFAULT '';

-- A program that logs its hours as classes has groups on its roster, not
-- students: there is nobody there to hold a result until an admin says so.
UPDATE "Program" SET "resultCategories" = '' WHERE "classHours" = 1;

-- AlterTable
ALTER TABLE "StudentApplication" ADD COLUMN "entryYear" INTEGER;

-- CreateTable
CREATE TABLE "StudentResult" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "studentId" TEXT NOT NULL,
    "programId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "titleKey" TEXT NOT NULL,
    "detail" TEXT,
    "outcome" TEXT,
    "score" TEXT,
    "attendanceYear" INTEGER,
    "fullAid" BOOLEAN NOT NULL DEFAULT false,
    "link" TEXT,
    "testimonial" TEXT,
    "byStudent" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT,
    "updatedById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "StudentResult_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "StudentProfile" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "StudentResult_programId_fkey" FOREIGN KEY ("programId") REFERENCES "Program" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "StudentResult_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "StudentResult_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "StudentResult_programId_category_idx" ON "StudentResult"("programId", "category");

-- CreateIndex
CREATE INDEX "StudentResult_studentId_programId_category_titleKey_idx" ON "StudentResult"("studentId", "programId", "category", "titleKey");
