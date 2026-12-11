-- The event a drafted story was about (event.ts eventKeys: company + kind of event, or organisation
-- + kind + figure), so a later run doesn't draft the same event again from another headline.
ALTER TABLE "SeenStory" ADD COLUMN "eventKeys" TEXT[] DEFAULT ARRAY[]::TEXT[];
CREATE INDEX "SeenStory_eventKeys_idx" ON "SeenStory" USING GIN ("eventKeys");
