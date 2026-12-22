export const queryKeys = {
  resources: (userId: string) => [userId, "resources"] as const,
  resourceList: (userId: string) => [userId, "resources", "list"] as const,
  resourceDetail: (userId: string, resourceId: string) =>
    [userId, "resources", "detail", resourceId] as const,
  categories: (userId: string) => [userId, "categories"] as const,
  tags: (userId: string) => [userId, "tags"] as const,
};
