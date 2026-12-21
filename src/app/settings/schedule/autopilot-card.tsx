import { Badge } from "@/components/ui/badge";
import { SEND_GAP_MS } from "@/features/articles/autopilot";
import type { AutopilotSetting } from "@/features/articles/autopilot-settings";
import { formatIst } from "@/features/dashboard/format";
import { AutopilotToggle } from "./autopilot-toggle";

export type TelegramReadiness = {
  /** TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET are set. */
  configured: boolean;
  /** TELEGRAM_CHAT_IDS: the chats whose replies choose drafts. */
  chats: number;
};

export type WordPressReadiness = {
  /** WORDPRESS_SEND_FROM=server with WORDPRESS_USERNAME and WORDPRESS_APP_PASSWORD. */
  canSend: boolean;
  /**
   * The Mac publisher sends instead (WORDPRESS_SEND_FROM=browser with PUBLISHER_TOKEN), and when
   * it last called (null: never).
   */
  publisher: { lastSeen: string | null; away: boolean; cutOff: boolean } | null;
  /** WORDPRESS_POST_STATUS: publish (live) or draft. */
  postStatus: string;
  dryRun: boolean;
};

/** Admins (/settings/schedule): the autopilot's switch and what it needs to publish. */
export function AutopilotCard({
  setting,
  wordpress,
  telegram,
}: {
  setting: AutopilotSetting;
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
            On, the drafts of research runs that finish after it was switched on (all of them, or
            the ones chosen by replying to the Telegram bot&apos;s numbered list, like &ldquo;1 2
            5&rdquo;) are fixed with AI, approved, given a banner image and sent to WordPress by
            themselves: the first at once, then one every {SEND_GAP_MS / 60_000} minutes. A draft
            with investment advice or an empty section that Fix with AI can&apos;t mend waits for an
            editor, and so does a draft an editor has started editing. Everything it does is in each
            article&apos;s history, by &ldquo;Autopilot&rdquo;.
          </p>
        </div>
        <AutopilotToggle
          current={setting.enabled ? setting.mode : "off"}
          telegramReady={telegram.configured}
        />
      </div>
      <dl className="mt-3 divide-y divide-border text-sm sm:text-base">
        <div className="grid gap-1 py-3 sm:grid-cols-[11rem_1fr] sm:gap-4">
          <dt className="text-muted-foreground">Status</dt>
          <dd className="font-medium">
            {setting.enabled ? (
              <Badge variant="success">
                {setting.mode === "telegram" ? "On · chosen on Telegram" : "On · all drafts"}
              </Badge>
            ) : (
              <Badge variant="neutral">Off</Badge>
            )}
            {setting.updatedAt && (
              <span className="ml-2 text-xs font-normal text-muted-foreground">
                since {formatIst(setting.updatedAt)}
                {setting.updatedBy
                  ? ` · by ${setting.updatedBy}`
                  : setting.enabled && " · on by default once Telegram was set up"}
              </span>
            )}
          </dd>
        </div>
        <div className="grid gap-1 py-3 sm:grid-cols-[11rem_1fr] sm:gap-4">
          <dt className="text-muted-foreground">WordPress</dt>
          <dd className="font-medium">
            {wordpress.publisher ? (
              <span>
                Sent by the publisher Mac on the company VPN, one every {SEND_GAP_MS / 60_000}{" "}
                minutes (WORDPRESS_POST_STATUS={wordpress.postStatus}).{" "}
                <span
                  className={
                    wordpress.publisher.away ? "text-warning" : "font-normal text-muted-foreground"
                  }
                >
                  {wordpress.publisher.lastSeen
                    ? `Last seen ${formatIst(wordpress.publisher.lastSeen)}`
                    : "Not seen yet: run scripts/install-publisher.sh on the Mac"}
                  {wordpress.publisher.cutOff
                    ? ": it can't reach WordPress (not on the VPN?), so articles wait"
                    : wordpress.publisher.lastSeen &&
                      wordpress.publisher.away &&
                      ": it's off or not on the VPN, so articles wait"}
                  .
                </span>
              </span>
            ) : !wordpress.canSend ? (
              <span className="text-warning">
                Can&apos;t publish: set WORDPRESS_SEND_FROM=server with WORDPRESS_USERNAME and
                WORDPRESS_APP_PASSWORD in Vercel, or run the publisher Mac (PUBLISHER_TOKEN). Until
                then it only fixes, approves and makes images.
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
                Vercel, then Connect Telegram.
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
