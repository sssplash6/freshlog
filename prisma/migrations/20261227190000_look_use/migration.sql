-- AlterTable
-- Which version of the website somebody opened last, and when. Null until they
-- next open it.
ALTER TABLE "User" ADD COLUMN "look" TEXT;
ALTER TABLE "User" ADD COLUMN "lookAt" DATETIME;
