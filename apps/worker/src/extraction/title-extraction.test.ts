import { describe, expect, it } from "vitest";
import { extractDocument } from "./parser-worker.js";

describe("Stage 23 — Structured-data, metadata, heading & content title extraction", () => {
  it("prefers specific JobPosting JSON-LD title (+ organisation) over generic og:title and document title", () => {
    const html = `<!doctype html>
      <html lang="en">
        <head>
          <title>PwC Careers</title>
          <meta property="og:title" content="PwC" />
          <meta property="og:site_name" content="PwC" />
          <script type="application/ld+json">
            {
              "@context": "https://schema.org",
              "@type": "JobPosting",
              "title": "MS IT Infra Cloud Associate – Network Operations",
              "hiringOrganization": { "@type": "Organization", "name": "PwC" }
            }
          </script>
        </head>
        <body>
          <main>
            <h1>MS IT Infra Cloud Associate – Network Operations</h1>
            <p>Join our global cloud infrastructure and network operations team to maintain resilient systems across hybrid environments with continuous monitoring and incident management.</p>
          </main>
        </body>
      </html>`;

    const result = extractDocument({
      html,
      sourceUrl:
        "https://jobs-ta.pwc.com/global/en/job/781086WD/MS-IT-Infra-Cloud-Associate-Network-operate",
    });

    expect(result.status).toBe("extracted");
    expect(result.title).toBe("MS IT Infra Cloud Associate – Network Operations | PwC");
  });

  it("Aaj Tak regression: extracts grounded NewsArticle headline backed by extracted content (including six days only when stated)", () => {
    const html = `<!doctype html>
      <html lang="en">
        <head>
          <title>Aaj Tak - India News</title>
          <meta property="og:title" content="Aaj Tak" />
          <meta property="og:site_name" content="Aaj Tak" />
          <script type="application/ld+json">
            {
              "@context": "https://schema.org",
              "@graph": [
                {
                  "@type": "NewsArticle",
                  "headline": "Six-Year-Old Child Rescued Alive After Six Days in Kashmir's Gurez Valley"
                }
              ]
            }
          </script>
        </head>
        <body>
          <article>
            <h1>Six-Year-Old Child Rescued Alive After Six Days in Kashmir's Gurez Valley</h1>
            <p>Rescue teams in Kashmir's Gurez Valley pulled a six-year-old child named Suhel alive from snow debris six days after an avalanche struck the region. Local officials confirmed the child survived and was taken for medical evaluation.</p>
          </article>
        </body>
      </html>`;

    const result = extractDocument({
      html,
      sourceUrl:
        "https://www.aajtak.in/india/news/story/kashmir-gurez-valley-avalanche-rescue-six-year-child-suhel-survives-ntc-acwi-rptc-2735999-2027-01-01",
    });

    expect(result.status).toBe("extracted");
    expect(result.title).toBe(
      "Six-Year-Old Child Rescued Alive After Six Days in Kashmir's Gurez Valley",
    );
    expect(result.readableText).toContain("six days");
  });

  it("prefers article <h1> over conflicting generic metadata", () => {
    const html = `<!doctype html>
      <html lang="en">
        <head>
          <title>Home - News Portal</title>
          <meta property="og:title" content="News Portal" />
          <meta property="og:site_name" content="News Portal" />
        </head>
        <body>
          <article>
            <h1>Understanding PostgreSQL Row-Level Security Policies</h1>
            <p>Row-level security lets PostgreSQL enforce fine-grained multi-tenant isolation directly inside the database engine for every query and background worker session.</p>
          </article>
        </body>
      </html>`;

    const result = extractDocument({
      html,
      sourceUrl: "https://news.example.com/tech/postgresql-rls",
    });

    expect(result.status).toBe("extracted");
    expect(result.title).toBe("Understanding PostgreSQL Row-Level Security Policies");
  });

  it("extracts Product, Recipe, VideoObject, Course, and SoftwareApplication names from JSON-LD", () => {
    const cases: Array<{ type: string; field: "name" | "headline"; value: string }> = [
      { type: "Product", field: "name", value: "Keychron Q1 Pro Wireless Mechanical Keyboard" },
      { type: "Recipe", field: "name", value: "Classic Sourdough Focaccia with Rosemary" },
      { type: "VideoObject", field: "name", value: "PostgreSQL Indexing Explained Visually" },
      { type: "Course", field: "name", value: "CS50 Introduction to Computer Science" },
      { type: "SoftwareApplication", field: "name", value: "SaveDue Bookmark Manager" },
      { type: "BlogPosting", field: "headline", value: "Zero-Downtime Schema Migrations" },
    ];

    for (const tc of cases) {
      const html = `<!doctype html>
        <html lang="en">
          <head>
            <title>Example Site</title>
            <script type="application/ld+json">${JSON.stringify({
              "@context": "https://schema.org",
              "@type": tc.type,
              [tc.field]: tc.value,
            })}</script>
          </head>
          <body>
            <main><p>${tc.value} is described in detail on this public webpage with helpful overview text for readers and visitors exploring the topic.</p></main>
          </body>
        </html>`;
      const res = extractDocument({ html, sourceUrl: "https://example.com/item/123" });
      expect(res.title, tc.type).toBe(tc.value);
    }
  });

  it("rejects error pages, CAPTCHA challenges, and generic login titles safely", () => {
    const captchaHtml = `<!doctype html>
      <html>
        <head><title>Just a moment...</title><meta property="og:title" content="Attention Required! | Cloudflare" /></head>
        <body><p>Checking your browser before accessing the site.</p></body>
      </html>`;
    const captchaRes = extractDocument({
      html: captchaHtml,
      sourceUrl: "https://example.com/story/cool-article",
    });
    expect(captchaRes.title).toBeNull();

    const loginHtml = `<!doctype html>
      <html>
        <head><title>Sign in</title></head>
        <body><form><input type="password" /></form><p>Sign in to continue reading.</p></body>
      </html>`;
    const loginRes = extractDocument({
      html: loginHtml,
      sourceUrl: "https://example.com/article/deep-dive",
    });
    expect(loginRes.status).toBe("limited");
    expect(loginRes.reasonCode).toBe("LOGIN_WALL_DETECTED");
    expect(loginRes.title).toBeNull();
  });

  it("safely ignores malformed, oversized, or deeply nested JSON-LD without throwing", () => {
    const deepObj = JSON.stringify(
      Array.from({ length: 15 }).reduce<unknown>((acc) => ({ mainEntity: acc }), {
        "@type": "Article",
        headline: "Should Not Blow Stack",
      }),
    );
    const html = `<!doctype html>
      <html>
        <head>
          <title>Safe Fallback Article Title</title>
          <script type="application/ld+json">{bad json</script>
          <script type="application/ld+json">${"x".repeat(70_000)}</script>
          <script type="application/ld+json">${deepObj}</script>
        </head>
        <body>
          <main><p>Readable article content discussing safe JSON parsing and bounded traversal in Node.js worker threads for production resilience.</p></main>
        </body>
      </html>`;
    const res = extractDocument({ html, sourceUrl: "https://example.com/safe-json" });
    expect(res.status).toBe("extracted");
    expect(res.title).toBe("Safe Fallback Article Title");
  });

  it("FIX-S23R-03: rejects expired job/auth-wall titles and ignores secondary JSON-LD recommendations", () => {
    const expiredJobHtml = `<!doctype html>
      <html>
        <head>
          <title>This job is no longer available | LinkedIn</title>
          <meta property="og:title" content="The job you are looking for has been filled" />
        </head>
        <body><main><p>Explore other open positions on our careers portal.</p></main></body>
      </html>`;
    const expiredRes = extractDocument({
      html: expiredJobHtml,
      sourceUrl: "https://careers.example.com/jobs/cloud-engineer",
    });
    expect(expiredRes.title).toBeNull();

    const legArticleHtml = `<!doctype html>
      <html>
        <head>
          <title>How to Fix Job Not Found Errors in a Recruitment Portal</title>
        </head>
        <body>
          <article>
            <h1>How to Fix Job Not Found Errors in a Recruitment Portal</h1>
            <p>Debugging job not found errors in a recruitment portal requires checking slug canonicalisation, expired listing redirects, and search index consistency across deploys.</p>
          </article>
        </body>
      </html>`;
    const legRes = extractDocument({
      html: legArticleHtml,
      sourceUrl: "https://blog.example.com/how-to-fix-job-not-found-errors",
    });
    expect(legRes.status).toBe("extracted");
    expect(legRes.title).toBe("How to Fix Job Not Found Errors in a Recruitment Portal");

    // Primary entity URL match beats an unrelated recommendation entry inside @graph / ItemList.
    const recommendationHtml = `<!doctype html>
      <html lang="en">
        <head>
          <title>Primary PostgreSQL Indexing Guide</title>
          <script type="application/ld+json">
            {
              "@context": "https://schema.org",
              "@graph": [
                {
                  "@type": "ItemList",
                  "itemListElement": [
                    { "@type": "Article", "headline": "Unrelated Recommended Gardening Tips" }
                  ]
                },
                {
                  "@type": "Article",
                  "url": "https://docs.example.com/guides/postgresql-indexing",
                  "headline": "Primary PostgreSQL Indexing Guide",
                  "relatedLink": [
                    { "@type": "Article", "headline": "Completely Different Sidebar Story" }
                  ]
                }
              ]
            }
          </script>
        </head>
        <body>
          <article>
            <h1>Primary PostgreSQL Indexing Guide</h1>
            <p>This primary PostgreSQL indexing guide covers B-tree, GIN, and partial index strategies for high-throughput relational queries and predictable cursor pagination.</p>
          </article>
        </body>
      </html>`;
    const recRes = extractDocument({
      html: recommendationHtml,
      sourceUrl: "https://docs.example.com/guides/postgresql-indexing",
    });
    expect(recRes.status).toBe("extracted");
    expect(recRes.title).toBe("Primary PostgreSQL Indexing Guide");
  });
});
