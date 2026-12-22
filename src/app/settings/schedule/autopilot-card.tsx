import { Badge } from "@/components/ui/badge";
import { SEND_GAP_MS } from "@/features/articles/autopilot";
import { AutopilotActions } from "./autopilot-actions";

export type TelegramReadiness = {
  /** TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET are set. */
  configured: boolean;
  /** TELEGRAM_CHAT_IDS: the chats whose replies choose drafts. */
  chats: number;
  /** Vercel tells the production address (VERCEL_PROJECT_PRODUCTION_URL), so the bot connects itself. */
  autoConnect: boolean;
};

export type WordPressReadiness = {
  /** WORDPRESS_SEND_FROM=server with WORDPRESS_USERNAME and WORDPRESS_APP_PASSWORD. */
  canSend: boolean;
  /** WORDPRESS_POST_STATUS: publish (live) or draft. */
  postStatus: string;
  dryRun: boolean;
};

/** Admins (/settings/schedule): the autopilot (always on with Telegram) and what it needs. */
export function AutopilotCard({
  wordpress,
  telegram,
}: {
  wordpress: WordPressReadiness;
  telegram: TelegramReadiness;
}) {
  return (
    <section
      aria-label="Autopilot"
      className="surface-raised flex flex-col rounded-lg border border-border bg-card p-4 sm:p-5"
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="font-display text-base font-semibold tracking-tight">Autopilot</h2>
          <p className="mt-1 max-w-2xl text-xs text-muted-foreground">
            When a research run finishes, the Telegram bot sends its drafts to the chats, each with
            Publish and Skip. A draft tapped Publish is fixed with AI, approved, given a banner
            image and sent to WordPress by itself: the first at once, then one every{" "}
            {SEND_GAP_MS / 60_000} minutes. A draft Fix with AI can&apos;t mend (investment advice,
            an empty section) is held, with a Try again button on Telegram; so is one an editor has
            started editing. Everything it does is in each article&apos;s history, by
            &ldquo;Autopilot&rdquo;.
          </p>
        </div>
        <AutopilotActions telegramReady={telegram.configured && telegram.chats > 0} />
      </div>
      <dl className="mt-3 divide-y divide-border text-sm sm:text-base">
        <div className="grid gap-1 py-3 sm:grid-cols-[11rem_1fr] sm:gap-4">
          <dt className="text-muted-foreground">Status</dt>
          <dd className="font-medium">
            {telegram.configured && telegram.chats > 0 ? (
              <Badge variant="success">On · drafts chosen on Telegram</Badge>
            ) : (
              <Badge variant="neutral">Waiting for the Telegram bot</Badge>
            )}
          </dd>
        </div>
        <div className="grid gap-1 py-3 sm:grid-cols-[11rem_1fr] sm:gap-4">
          <dt className="text-muted-foreground">WordPress</dt>
          <dd className="font-medium">
            {!wordpress.canSend ? (
              <span className="text-warning">
                Can&apos;t publish: set WORDPRESS_SEND_FROM=server with WORDPRESS_USERNAME and
                WORDPRESS_APP_PASSWORD in Vercel. Until then it only fixes, approves and makes
                images.
              </span>
            ) : wordpress.dryRun ? (
              <span className="text-warning">Dry run (WORDPRESS_DRY_RUN=1): nothing is sent.</span>
            ) : wordpress.postStatus === "publish" ? (
              "Posts go live on the website (WORDPRESS_POST_STATUS=publish)."
            ) : (
              `Posts are saved in WordPress as "${wordpress.postStatus}" (WORDPRESS_POST_STATUS): someone publishes them there.`
            )}
          </dd>
        </div>
        <div className="grid gap-1 py-3 sm:grid-cols-[11rem_1fr] sm:gap-4">
          <dt className="text-muted-foreground">Telegram</dt>
          <dd className="font-medium">
            {!telegram.configured ? (
              <span className="text-muted-foreground">
                Not set up: TELEGRAM_BOT_TOKEN (from @BotFather) and TELEGRAM_WEBHOOK_SECRET in
                Vercel; the bot connects itself.
              </span>
            ) : !telegram.autoConnect ? (
              <span className="text-warning">
                The bot can&apos;t connect itself: Vercel doesn&apos;t expose
                VERCEL_PROJECT_PRODUCTION_URL. Turn on &ldquo;Automatically expose System
                Environment Variables&rdquo; in the project&apos;s settings, then redeploy.
              </span>
            ) : telegram.chats === 0 ? (
              <span className="text-warning">
                No chats: send /start to the bot, put the chat id it answers in TELEGRAM_CHAT_IDS.
              </span>
            ) : (
              `${telegram.chats} chat${telegram.chats === 1 ? "" : "s"} get each run's drafts and choose them; they're told what was published or held.`
            )}
          </dd>
        </div>
      </dl>
    </section>
  );
}
