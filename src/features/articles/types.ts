import type { CandidateReport, DraftCheck, ResearchDraft } from "@/features/research/types";
import type { WordPressFields, WordPressPayload } from "./wordpress-api";

/** draft → ready (approved, checks pass) or rejected. A ready article can be sent to WordPress. */
export type ArticleStatus = "draft" | "ready" | "rejected";

/** The fields an editor writes. `body` is the Markdown subset rendered by ArticleBody. */
export type ArticleFields = {
  headline: string;
  summary: string;
  body: string;
  seoTitle: string;
  seoDescription: string;
  category: string;
  tags: string[];
};

/** What happened to an article: the approval record. */
export type ArticleEventKind =
  | "created"
  | "saved"
  | "ready"
  | "rejected"
  | "restored"
  | "reopened"
  /** Sent to WordPress (created or updated the post). */
  | "sent"
  /** A banner image was generated (or regenerated). */
  | "image"
  /** What the autopilot did or why it stopped (autopilot.ts). */
  | "autopilot";

export type ArticleEvent = {
  kind: ArticleEventKind;
  /** Rejection reason, what the editor confirmed when marking ready, or why it reopened. */
  note: string;
  /** The article's version after the event. */
  version: number;
  at: string;
  /** Null when the account no longer exists. */
  userName: string | null;
};

export type Article = ArticleFields & {
  id: string;
  runId: string;
  candidateId: string;
  status: ArticleStatus;
  /** Deterministic checks from the last save (figures, copying, advice, lengths). */
  checks: DraftCheck[];
  version: number;
  createdAt: string;
  updatedAt: string;
  /** Name of the account that saved it last (null before accounts existed). */
  updatedByName: string | null;
  /** Oldest first. Empty for articles edited before 4 Dec 2026 (no record was kept). */
  history: ArticleEvent[];
  /** The WordPress post it was last sent to; null until sent. */
  wordpress: WordPressPost | null;
  /** Its banner image (bytes at /api/articles/[id]/image); null until generated. */
  image: {
    mimeType: string;
    createdAt: string;
    wpMediaId: number | null;
    /** The sent image this one replaced, deleted from WordPress with the next send. */
    replacedWpMediaId: number | null;
    /** The picture description it was made from. */
    prompt: string;
  } | null;
};

export type WordPressPost = {
  postId: number;
  /** As WordPress reports it: a ?p= preview link while the post is a draft. */
  link: string;
  /** WordPress's status for the post after the last send (draft, pending, publish …). */
  status: string;
  sentAt: string;
};

export type ArticleSummary = Pick<
  Article,
  | "id"
  | "runId"
  | "candidateId"
  | "status"
  | "headline"
  | "category"
  | "updatedAt"
  | "updatedByName"
  | "version"
> & {
  /** Who marked it ready, and when (ready articles with a recorded approval only). */
  approvedByName: string | null;
  approvedAt: string | null;
  /** WordPress's status for its post after the last send (draft, publish …); null if never sent. */
  wordpressStatus: string | null;
  /** Ready, and never sent or changed since it was last sent: "Send all approved" sends it. */
  needsSend: boolean;
  /** Why a sent article needs sending again: its text changed, or only its image is new. */
  sendReason: "changed" | "image" | null;
  hasImage: boolean;
  /** Its image is in an older style (generated before the current one): regenerate it. */
  oldImage: boolean;
};

/** What the editor shows beside the text: the AI draft it came from and the story's evidence. */
export type ArticleContext = {
  draft: ResearchDraft;
  story: Pick<
    CandidateReport,
    "headline" | "url" | "publisher" | "publishedAt" | "claims" | "evidence"
  >;
  /** Topic names a category may take. */
  categories: string[];
  /** Verification's warnings about the story; marking ready needs the editor to confirm them. */
  warnings: string[];
};

/** PATCH /api/articles/[id] body. */
export type ArticleSaveRequest = ArticleFields & {
  /** The version the editor started from; a mismatch means another tab saved first (409). */
  version: number;
  status?: ArticleStatus;
  /** Required to mark a partially verified story ready: the editor checked those claims. */
  confirmPartial?: boolean;
  /** Required to mark a story with verification warnings ready: the editor checked them. */
  confirmWarnings?: boolean;
  /** Required when rejecting: why. */
  reason?: string;
  /**
   * Approving: the failing blocking checks the reviewer allows (approves without fixing). Only
   * ALLOWABLE_CHECKS; recorded in the article's history.
   */
  allowChecks?: DraftCheck["check"][];
};

/** "Fix with AI": the editor's current text and, optionally, which failing checks to fix. */
export type ArticleFixRequest = ArticleFields & { checks?: DraftCheck["check"][] };

/** The AI's fixed text, not saved: the editor reviews it and saves. */
export type ArticleFixResponse = {
  fields: ArticleFields;
  /** The checks on the fixed text. */
  checks: DraftCheck[];
  /** Checks that failed before and pass now. */
  fixed: DraftCheck["check"][];
  /** Checks that were to be fixed and still fail. */
  remaining: DraftCheck["check"][];
};

/** Checks that block "ready": facts and compliance. Lengths are editorial advice only. */
export const BLOCKING_CHECKS: readonly DraftCheck["check"][] = [
  "figures",
  "no_copying",
  "no_advice",
  "no_hype",
];

/**
 * Blocking checks a reviewer may allow: approve without fixing, when the check is wrong for this
 * article (say a copied list of names). Investment advice always has to be fixed (SEBI).
 */
export const ALLOWABLE_CHECKS: readonly DraftCheck["check"][] = [
  "figures",
  "no_copying",
  "no_hype",
];

export const STATUS_LABEL: Record<ArticleStatus, string> = {
  draft: "In editing",
  ready: "Approved",
  rejected: "Rejected",
};

/** What the browser needs to send an article itself (WORDPRESS_SEND_FROM=browser). */
export type WordPressPrepared = {
  url: string;
  /** The post type's REST base (WORDPRESS_POST_TYPE), e.g. lemonn_news. */
  postType: string;
  post: WordPressPayload;
  /** ACF fields written after the post (e.g. seo), through ACF's REST API (or the ACF to REST-API plugin). */
  fields: WordPressFields;
  /** WORDPRESS_DRY_RUN: show the request, send nothing. */
  dryRun: boolean;
  /**
   * The banner image: uploaded to WordPress media first (unless already uploaded, mediaId), then
   * used as the featured image and the banner field. null: the article has none.
   */
  image: {
    /** Where this browser fetches the bytes (our own API). */
    path: string;
    mimeType: string;
    filename: string;
    alt: string;
    mediaId: number | null;
    /** The media item of the image this one replaced: deleted after the new one is sent. */
    replacedMediaId: number | null;
  } | null;
  /** The post to update, or null to create one. */
  existingId: number | null;
  /** The shared login from WORDPRESS_USERNAME / WORDPRESS_APP_PASSWORD; absent: the admin's own. */
  login?: { username: string; appPassword: string };
};

/** The dashboard's article cards: what editors and admins still have to do, and what went out. */
export type ArticleCounts = { editing: number; toSend: number; sentToday: number };

/** An AI draft of a recent run that nobody has opened in the editor yet. */
export type UnreviewedDraft = {
  runId: string;
  runCreatedAt: string;
  candidateId: string;
  headline: string;
  category: string;
};
