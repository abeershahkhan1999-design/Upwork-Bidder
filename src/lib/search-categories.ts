// Upwork top-level categories a saved search can be limited to. Upwork's
// keyword search matches by meaning, so "Web, Mobile & Software Dev" cuts the
// sales, admin and legal jobs a broad query brings back. Keep in step with the
// check constraint in supabase/categories.sql.
export const SEARCH_CATEGORIES = [
  "Web, Mobile & Software Dev",
  "Data Science & Analytics",
  "IT & Networking",
  "Engineering & Architecture",
] as const;
