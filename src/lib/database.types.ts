// Hand-written to match supabase/schema.sql. Regenerate with
// `supabase gen types typescript` once the project is live if the schema drifts.

export type UserRole = "super_admin" | "team_lead" | "bidder";
export type ProposalStatus =
  | "no_reply"
  | "viewed"
  | "replied"
  | "interview"
  | "hired";

// ───────────── Upwork Scout (supabase/scout.sql)
export type ScoutJobType = "any" | "hourly" | "fixed";
export type ScoutExperience = "any" | "ENTRY_LEVEL" | "INTERMEDIATE" | "EXPERT";

export type UpworkConnectionRow = {
  id: number;
  access_token: string;
  refresh_token: string;
  expires_at: string;
  connected_by: string | null;
  connected_at: string;
  updated_at: string;
}

export type ScoutSearchRow = {
  id: string;
  name: string;
  query: string | null;
  skills: string | null;
  exclude_terms: string | null;
  job_type: ScoutJobType;
  experience_level: ScoutExperience;
  min_fixed_budget: number | null;
  min_hourly_rate: number | null;
  max_proposals: number | null;
  verified_payment_only: boolean;
  /** Client location filter sent to Upwork, e.g. "United States". Null = anywhere. */
  client_location: string | null;
  /** Upwork category the search is limited to, e.g. "Web, Mobile & Software Dev". Null = all. */
  category: string | null;
  /** "search" is run by the sync; "pasted" is the tag on jobs pasted by link. */
  kind: "search" | "pasted";
  active: boolean;
  synced_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export type ScoutRulesRow = {
  id: number;
  high_pay_slabs: number[];
  business_keywords: string[];
  blocked_countries: string[];
  skip_blocked_on_import: boolean;
  exclude_keywords: string[];
  /** Scoring settings the team changed; the rest use DEFAULT_SCORING. */
  scoring: Record<string, unknown>;
  updated_by: string | null;
  updated_at: string;
}

export type ScoutJobRow = {
  upwork_id: string;
  ciphertext: string;
  title: string;
  description: string;
  url: string;
  job_type: "hourly" | "fixed" | null;
  fixed_budget: number | null;
  hourly_min: number | null;
  hourly_max: number | null;
  currency: string | null;
  experience_level: string | null;
  category: string | null;
  subcategory: string | null;
  duration_label: string | null;
  skills: string[];
  total_applicants: number | null;
  proposals_tier: string | null;
  client_country: string | null;
  client_total_spent: number | null;
  client_total_hires: number | null;
  client_feedback: number | null;
  client_reviews: number | null;
  client_verified: boolean | null;
  // Client details for the scoring engine (supabase/scoring.sql)
  invites_sent: number | null;
  interviewing: number | null;
  hired_on_job: number | null;
  offers_on_job: number | null;
  client_jobs_posted: number | null;
  client_jobs_hired: number | null;
  client_hire_rate: number | null;
  client_open_jobs: number | null;
  client_hours: number | null;
  contractor_type: string | null;
  preferred_locations: string | null;
  job_status: string | null;
  details_at: string | null;
  details_tries: number;
  published_at: string;
  first_seen_at: string;
  last_seen_at: string;
  search_ids: string[];
}

/** Filled in later by ingest_job_details (supabase/scoring.sql). */
export type ScoutJobDetailKey =
  | "invites_sent" | "interviewing" | "hired_on_job" | "offers_on_job" | "client_jobs_posted"
  | "client_jobs_hired" | "client_hire_rate" | "client_open_jobs" | "client_hours" | "contractor_type"
  | "preferred_locations" | "job_status" | "details_at" | "details_tries";

export type ScoutRunRow = {
  id: number;
  started_at: string;
  finished_at: string | null;
  trigger: "cron" | "manual" | "claude";
  searches_run: number;
  jobs_fetched: number;
  jobs_new: number;
  error: string | null;
}

export interface Database {
  public: {
    Tables: {
      profiles: {
        Row: {
          id: string;
          email: string;
          full_name: string;
          initials: string;
          role: UserRole;
          active: boolean;
          created_at: string;
        };
        Insert: {
          id: string;
          email: string;
          full_name: string;
          initials: string;
          role: UserRole;
          active?: boolean;
          created_at?: string;
        };
        Update: Partial<{
          id: string;
          email: string;
          full_name: string;
          initials: string;
          role: UserRole;
          active: boolean;
          created_at: string;
        }>;
        Relationships: [];
      };
      proposals: {
        Row: {
          id: string;
          bidder_id: string;
          title: string;
          url: string | null;
          date_sent: string;
          month: string;
          category: string;
          subcategory: string | null;
          country: string;
          client_budget: number;
          connects: number;
          boosted: boolean;
          boost_connects: number;
          refunded_connects: number;
          status: ProposalStatus;
          lead: boolean;
          lead_value: number;
          actual_value: number | null;
          score: number | null;
          comment: string | null;
          reviewed_by: string | null;
          reviewed_at: string | null;
          created_at: string;
          updated_at: string;
        };
        Insert: {
          id?: string;
          bidder_id: string;
          title: string;
          url?: string | null;
          date_sent: string;
          category: string;
          subcategory?: string | null;
          country: string;
          client_budget?: number;
          connects?: number;
          boosted?: boolean;
          boost_connects?: number;
          refunded_connects?: number;
          status?: ProposalStatus;
          lead?: boolean;
          lead_value?: number;
          actual_value?: number | null;
          score?: number | null;
          comment?: string | null;
          reviewed_by?: string | null;
          reviewed_at?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: Partial<{
          id: string;
          bidder_id: string;
          title: string;
          url: string | null;
          date_sent: string;
          category: string;
          subcategory: string | null;
          country: string;
          client_budget: number;
          connects: number;
          boosted: boolean;
          boost_connects: number;
          refunded_connects: number;
          status: ProposalStatus;
          lead: boolean;
          lead_value: number;
          actual_value: number | null;
          score: number | null;
          comment: string | null;
          reviewed_by: string | null;
          reviewed_at: string | null;
          created_at: string;
          updated_at: string;
        }>;
        Relationships: [];
      };
      refund_pool: {
        Row: {
          month: string;
          bidder_id: string;
          connects: number;
        };
        Insert: {
          month: string;
          bidder_id: string;
          connects?: number;
        };
        Update: Partial<{ month: string; bidder_id: string; connects: number }>;
        Relationships: [];
      };
      targets: {
        Row: {
          month: string;
          bidder_id: string;
          leads_target: number;
          connects_cap: number;
          revenue_target: number;
          updated_by: string | null;
          updated_at: string;
        };
        Insert: {
          month: string;
          bidder_id: string;
          leads_target: number;
          connects_cap: number;
          revenue_target: number;
          updated_by?: string | null;
          updated_at?: string;
        };
        Update: Partial<{
          month: string;
          bidder_id: string;
          leads_target: number;
          connects_cap: number;
          revenue_target: number;
          updated_by: string | null;
          updated_at: string;
        }>;
        Relationships: [];
      };
      connects_imports: {
        Row: {
          id: string;
          bidder_id: string;
          month: string;
          raw_text: string;
          applied: { matches: { proposal_id: string; amount: number }[]; unassigned: number };
          created_at: string;
          created_by: string;
        };
        Insert: {
          id?: string;
          bidder_id: string;
          month: string;
          raw_text: string;
          applied: { matches: { proposal_id: string; amount: number }[]; unassigned: number };
          created_at?: string;
          created_by: string;
        };
        Update: Partial<{
          id: string;
          bidder_id: string;
          month: string;
          raw_text: string;
          applied: { matches: { proposal_id: string; amount: number }[]; unassigned: number };
          created_at: string;
          created_by: string;
        }>;
        Relationships: [];
      };
      upwork_connection: {
        Row: UpworkConnectionRow;
        Insert: Omit<UpworkConnectionRow, "connected_at" | "updated_at"> &
          Partial<Pick<UpworkConnectionRow, "connected_at" | "updated_at">>;
        Update: Partial<UpworkConnectionRow>;
        Relationships: [];
      };
      scout_searches: {
        Row: ScoutSearchRow;
        Insert: Omit<ScoutSearchRow, "id" | "created_at" | "updated_at" | "synced_at" | "kind"> &
          Partial<Pick<ScoutSearchRow, "id" | "created_at" | "updated_at" | "synced_at" | "kind">>;
        Update: Partial<ScoutSearchRow>;
        Relationships: [];
      };
      scout_jobs: {
        Row: ScoutJobRow;
        Insert: Omit<ScoutJobRow, "first_seen_at" | "last_seen_at" | ScoutJobDetailKey> &
          Partial<Pick<ScoutJobRow, "first_seen_at" | "last_seen_at" | ScoutJobDetailKey>>;
        Update: Partial<ScoutJobRow>;
        Relationships: [];
      };
      scout_rules: {
        Row: ScoutRulesRow;
        Insert: never;
        Update: Partial<Omit<ScoutRulesRow, "id">>;
        Relationships: [];
      };
      scout_job_opens: {
        Row: { user_id: string; upwork_id: string; opened_at: string };
        Insert: { upwork_id: string; user_id?: string; opened_at?: string };
        Update: never;
        Relationships: [];
      };
      scout_seen_marks: {
        Row: { user_id: string; seen_before: string };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      scout_runs: {
        Row: ScoutRunRow;
        Insert: Partial<Omit<ScoutRunRow, "id">> & Pick<ScoutRunRow, "trigger">;
        Update: Partial<Omit<ScoutRunRow, "id">>;
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: {
      scout_claim_refresh: {
        Args: { p_cooldown_seconds?: number };
        Returns: number;
      };
      scout_mark_all_opened: {
        Args: Record<string, never>;
        Returns: string;
      };
      scout_release_refresh: {
        Args: Record<string, never>;
        Returns: undefined;
      };
      scout_request_job: {
        Args: { p_url: string };
        Returns: { status: "queued" | "exists"; upwork_id: string | null };
      };
      apply_connects_refunds: {
        Args: {
          p_bidder: string;
          p_month: string;
          p_matches: { proposal_id: string; amount: number }[];
          p_unassigned: number;
          p_raw: string;
        };
        Returns: undefined;
      };
      current_role_of: {
        Args: Record<string, never>;
        Returns: UserRole;
      };
      team_email_allowed: {
        Args: { p_email: string };
        Returns: boolean;
      };
      prune_scout: {
        Args: Record<string, never>;
        Returns: undefined;
      };
    };
    Enums: {
      user_role: UserRole;
      proposal_status: ProposalStatus;
      scout_job_type: ScoutJobType;
      scout_experience: ScoutExperience;
    };
    CompositeTypes: Record<string, never>;
  };
}
