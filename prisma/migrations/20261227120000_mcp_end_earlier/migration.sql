-- Whether the person asked to end the app's earlier connections. Kept with the
-- code, since they end when it is redeemed and not when the box is ticked.
ALTER TABLE "McpAuthCode" ADD COLUMN "endEarlier" BOOLEAN NOT NULL DEFAULT false;
