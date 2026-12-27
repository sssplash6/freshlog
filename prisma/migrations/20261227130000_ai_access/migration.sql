-- Who may connect their own Claude or ChatGPT. Off for everybody, until a
-- platform admin turns it on for them.
ALTER TABLE "User" ADD COLUMN "aiAccess" BOOLEAN NOT NULL DEFAULT false;
