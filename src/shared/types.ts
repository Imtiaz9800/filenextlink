export interface CatalogCategory {
  id: number;
  name: string;
  postCount: number;
}

export interface DbCategoryRecord {
  id: number;
  name: string;
  source_chat_id: string | null;
  post_count: number;
  created_at: string;
}

export interface DbForceSubChannel {
  id: number;
  chat_id: string;
  title: string;
  invite_link: string | null;
  created_at: string;
}

export interface CatalogPost {
  id: number;
  title: string;
  thumbnailUrl: string | null;
  hasVideoLink: boolean;
  categoryId: number | null;
  categoryName: string | null;
  createdAt: string;
}

export interface PaginatedPostsResponse {
  items: CatalogPost[];
  categories: CatalogCategory[];
  page: number;
  limit: number;
  total: number;
  hasMore: boolean;
  botUsername: string | null;
}

export interface DeliverResponse {
  ok: boolean;
  deliveredCount: number;
  failedCount?: number;
  deepLink?: string;
  mode: 'telegram' | 'deeplink' | 'preview';
  message: string;
}

export interface DbPostRecord {
  id: number;
  title: string;
  caption: string;
  thumbnail_file_id: string | null;
  thumbnail_url: string | null;
  video_link: string | null;
  filenext_file_id?: string | null;
  source_chat_id: string | null;
  source_message_id: number | null;
  db_chat_id: string;
  db_message_id: number;
  category_id?: number | null;
  category_name?: string | null;
  deliver_count: number;
  created_at: string;
}

export interface BotStats {
  totalPosts: number;
  totalUsers: number;
  bannedUsers: number;
  totalDeliveries: number;
  deliveriesToday: number;
  dbChannelId: string | null;
  sourceChannelId: string | null;
  logChannelId: string | null;
  developerKeyConfigured: boolean;
  connectedApiUsers: number;
  convertedLinksCount: number;
  autoIndex: boolean;
  topPosts: Array<{ id: number; title: string; deliverCount: number }>;
}

export const MAX_BULK_SELECTION = 20;
