export interface MetricRecord {
  user: string;
  isServiceAccount: boolean;
  date: string;
  model: string;
  credits: number;
}

export interface MetricsResponse {
  records: MetricRecord[];
  cachedDays: string[];
  fetchedDays: string[];
}

export interface ManifestResponse {
  collectedDays: string[];
}

export interface TodayResponse {
  today: string;
}
