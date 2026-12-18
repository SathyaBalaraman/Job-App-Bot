export interface Job {
  /** Stable identity, used to avoid processing the same job twice. */
  key: string;
  description: string;
  title?: string;
  company?: string;
  location?: string;
  url?: string;
  /** Last day to apply, as YYYY-MM-DD. */
  closes?: string;
  /** True when only a shortened description was available. */
  partial?: boolean;
}
