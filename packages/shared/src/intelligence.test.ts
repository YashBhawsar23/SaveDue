import { describe, expect, it } from "vitest";
import {
  RELATED_RESOURCES_DEFAULT_LIMIT,
  RELATED_RESOURCES_MAX_LIMIT,
  relatedResourcesQuerySchema,
  relatedResourcesResponseSchema,
} from "./intelligence.js";

describe("Stage 16 — Intelligence & related-resource shared schemas", () => {
  it("validates limit bounds with safe defaults", () => {
    expect(relatedResourcesQuerySchema.parse({})).toEqual({
      limit: RELATED_RESOURCES_DEFAULT_LIMIT,
    });
    expect(relatedResourcesQuerySchema.parse({ limit: "1" })).toEqual({ limit: 1 });
    expect(
      relatedResourcesQuerySchema.parse({ limit: String(RELATED_RESOURCES_MAX_LIMIT) }),
    ).toEqual({
      limit: RELATED_RESOURCES_MAX_LIMIT,
    });
    expect(relatedResourcesQuerySchema.safeParse({ limit: 0 }).success).toBe(false);
    expect(relatedResourcesQuerySchema.safeParse({ limit: 11 }).success).toBe(false);
    expect(relatedResourcesQuerySchema.safeParse({ limit: "abc" }).success).toBe(false);
  });

  it("accepts safe related resource projections and rejects invalid payloads", () => {
    const valid = relatedResourcesResponseSchema.safeParse({
      sourceResourceId: "00000000-0000-4000-8000-000000000001",
      method: "deterministic_metadata_and_lexical",
      items: [
        {
          id: "00000000-0000-4000-8000-000000000002",
          originalUrl: "https://example.com/guide",
          normalisedUrl: "https://example.com/guide",
          title: "PostgreSQL Indexing Guide",
          categoryId: "00000000-0000-4000-8000-000000000003",
          tagIds: ["00000000-0000-4000-8000-000000000004"],
          isFavourite: false,
          status: "active",
          progressStatus: "unreviewed",
          updatedAt: "2026-12-26T00:00:00.000Z",
          score: 7.5,
          sharedTagCount: 1,
          matchReasons: ["shared_tags", "same_category"],
        },
      ],
    });
    expect(valid.success).toBe(true);

    // Reject unknown method pretending to be semantic AI
    expect(
      relatedResourcesResponseSchema.safeParse({
        sourceResourceId: "00000000-0000-4000-8000-000000000001",
        method: "semantic_vector",
        items: [],
      }).success,
    ).toBe(false);

    // Reject non-positive score or empty matchReasons
    expect(
      relatedResourcesResponseSchema.safeParse({
        sourceResourceId: "00000000-0000-4000-8000-000000000001",
        method: "deterministic_metadata_and_lexical",
        items: [
          {
            id: "00000000-0000-4000-8000-000000000002",
            originalUrl: "https://example.com/guide",
            normalisedUrl: "https://example.com/guide",
            title: null,
            categoryId: null,
            tagIds: [],
            isFavourite: false,
            status: "active",
            progressStatus: "unreviewed",
            updatedAt: "2026-12-26T00:00:00.000Z",
            score: 0,
            sharedTagCount: 0,
            matchReasons: [],
          },
        ],
      }).success,
    ).toBe(false);
  });
});
