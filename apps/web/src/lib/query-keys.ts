export const queryKeys = {
  dashboard: (userId: string) => [userId, "dashboard"] as const,
  resources: (userId: string) => [userId, "resources"] as const,
  /** Common prefix covering all search/filter/sort list variants for invalidation. */
  resourceList: (userId: string) => [userId, "resources", "list"] as const,
  resourceSearchList: (userId: string, canonicalKey: string) =>
    [userId, "resources", "list", canonicalKey] as const,
  resourceDetail: (userId: string, resourceId: string) =>
    [userId, "resources", "detail", resourceId] as const,
  relatedResourcesPrefix: (userId: string) => [userId, "resources", "related"] as const,
  relatedResources: (userId: string, resourceId: string) =>
    [userId, "resources", "related", resourceId] as const,
  categories: (userId: string) => [userId, "categories"] as const,
  tags: (userId: string) => [userId, "tags"] as const,
  reminders: (userId: string) => [userId, "reminders"] as const,
  remindersList: (userId: string, view: "upcoming" | "overdue") =>
    [userId, "reminders", view] as const,
  resourceReminder: (userId: string, resourceId: string) =>
    [userId, "reminders", "detail", resourceId] as const,
  notifications: (userId: string) => [userId, "notifications"] as const,
  notificationsList: (userId: string, view: "all" | "unread") =>
    [userId, "notifications", "list", view] as const,
  notificationUnreadCount: (userId: string) => [userId, "notifications", "unread-count"] as const,
  notificationPreferences: (userId: string) => [userId, "notifications", "preferences"] as const,
  owner: (userId: string) => [userId, "owner"] as const,
  ownerOverview: (userId: string) => [userId, "owner", "overview"] as const,
  ownerUsers: (userId: string, limit: number, cursor: string | null) =>
    [userId, "owner", "users", limit, cursor ?? "first"] as const,
};
