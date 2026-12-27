-- The bell asks two things on every page: how many are unread, by category,
-- and the newest six. Both read and sorted every row of the person asking.
DROP INDEX "Notification_userId_read_idx";
CREATE INDEX "Notification_userId_read_category_idx" ON "Notification"("userId", "read", "category");
CREATE INDEX "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt");

-- "Which mentors has somebody rated" (/feedback) looked through every meeting
-- of the school once per user, because no index began with the mentor.
CREATE INDEX "Session_mentorId_date_idx" ON "Session"("mentorId", "date");
