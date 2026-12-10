import "server-only";
import { DEFAULT_DISCLAIMER, wordpressConfig } from "@/lib/env";
import { getTestPage, listTestPages } from "./store";
import { readMinutes, splitFaqs } from "./news-format";
import { findSample, SAMPLE_STORIES, sampleAt, type SampleStory } from "./news-samples";
import { bodyHtml, slugOf } from "./wordpress";

/** What a news card or page shows for its picture: a generated banner, a sample's drawn one, or none. */
export type NewsBanner =
  | { kind: "image"; articleId: string; version: string }
  | { kind: "sample"; caption: string; from: string; to: string }
  | null;

export type NewsItem = {
  key: string;
  slug: string;
  headline: string;
  summary: string;
  category: string;
  publishedAt: string;
  readMinutes: number;
  banner: NewsBanner;
  /** A made-up story (news-samples.ts), not an article. */
  sample: boolean;
  approved: boolean;
};

const sampleItem = (s: SampleStory, now: number): NewsItem => ({
  key: s.slug,
  slug: s.slug,
  headline: s.headline,
  summary: s.summary,
  category: s.category,
  publishedAt: sampleAt(s, now),
  readMinutes: readMinutes(`${s.summary} ${s.body}`),
  banner: { kind: "sample", ...s.banner },
  sample: true,
  approved: true,
});

/** The /news list: test-published articles first (newest first), then the sample stories. */
export async function listNews(now = Date.now()): Promise<NewsItem[]> {
  const real = (await listTestPages()).map((s): NewsItem => ({
    key: s.id,
    slug: s.slug,
    headline: s.headline,
    summary: s.summary,
    category: s.category,
    publishedAt: s.publishedAt,
    readMinutes: s.readMinutes,
    banner: s.imageVersion ? { kind: "image", articleId: s.id, version: s.imageVersion } : null,
    sample: false,
    approved: s.status === "ready",
  }));
  return [...real, ...SAMPLE_STORIES.map((s) => sampleItem(s, now))];
}

export type NewsStory = NewsItem & {
  tags: string[];
  seoTitle: string;
  seoDescription: string;
  /** The story with Key takeaways, as HTML (escaped Markdown subset). */
  html: string;
  sourceHtml: string;
  disclaimer: string;
  faqs: { question: string; answerHtml: string }[];
  wordpressSlug: string;
  /** The article in the CMS (null for a sample). */
  articleId: string | null;
};

/** One story page: a test-published article, else a sample; null when neither has the slug. */
export async function getNewsStory(slug: string, now = Date.now()): Promise<NewsStory | null> {
  const page = await getTestPage(slug);
  if (page) {
    const { article } = page;
    return {
      key: article.id,
      slug,
      headline: article.headline,
      summary: article.summary,
      category: article.category,
      publishedAt: article.testPage?.publishedAt ?? article.updatedAt,
      readMinutes: page.readMinutes,
      banner: article.image
        ? { kind: "image", articleId: article.id, version: article.image.createdAt }
        : null,
      sample: false,
      approved: article.status === "ready",
      tags: article.tags,
      seoTitle: article.seoTitle,
      seoDescription: article.seoDescription,
      html: page.html,
      sourceHtml: page.sourceHtml,
      disclaimer: page.disclaimer,
      faqs: page.faqs,
      wordpressSlug: page.wordpressSlug,
      articleId: article.id,
    };
  }
  const s = findSample(slug);
  if (!s) return null;
  const { main, faqs } = splitFaqs(s.body);
  const publisher = s.publisher.replace(/[&<>"]/g, "");
  return {
    ...sampleItem(s, now),
    tags: s.tags,
    seoTitle: s.headline.slice(0, 60),
    seoDescription: s.summary.slice(0, 155),
    html: bodyHtml(main),
    sourceHtml: `<p><em>Source: ${publisher}, and official documents from the company.</em></p>`,
    disclaimer: wordpressConfig()?.disclaimer ?? DEFAULT_DISCLAIMER,
    faqs: faqs.map((f) => ({ question: f.question, answerHtml: bodyHtml(f.answer) })),
    wordpressSlug: slugOf(s.headline),
    articleId: null,
  };
}
