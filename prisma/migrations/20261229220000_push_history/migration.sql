CREATE TABLE "PushAttempt" (
  "attempt" TEXT NOT NULL PRIMARY KEY,
  "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "device" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "sentAt" TEXT NOT NULL,
  "responseAt" TEXT,
  "status" INTEGER,
  "result" TEXT,
  "receivedAt" TEXT,
  "displayAt" TEXT,
  "display" TEXT
);
CREATE INDEX "PushAttempt_userId_sentAt_idx" ON "PushAttempt"("userId","sentAt");
CREATE INDEX "PushAttempt_sentAt_idx" ON "PushAttempt"("sentAt");
