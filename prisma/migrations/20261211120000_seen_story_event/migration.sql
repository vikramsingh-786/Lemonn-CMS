-- The event a drafted story was about (company + kind of event), so a later run doesn't draft the
-- same event again from another publisher's headline.
ALTER TABLE "SeenStory" ADD COLUMN "eventKey" TEXT;
CREATE INDEX "SeenStory_eventKey_idx" ON "SeenStory"("eventKey");
