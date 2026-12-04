-- CreateTable
CREATE TABLE "ImportedSession" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "source" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "sessionId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "ImportedSession_sessionId_key" ON "ImportedSession"("sessionId");

-- CreateIndex
CREATE UNIQUE INDEX "ImportedSession_source_externalId_key" ON "ImportedSession"("source", "externalId");

