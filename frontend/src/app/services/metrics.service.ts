import { Injectable, inject } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { Observable } from 'rxjs';

import {
  ManifestResponse,
  MetricsResponse,
  TodayResponse,
} from '../models/metrics';

@Injectable({ providedIn: 'root' })
export class MetricsService {
  private readonly http = inject(HttpClient);
  private readonly base = '/api';

  today(): Observable<TodayResponse> {
    return this.http.get<TodayResponse>(`${this.base}/today`);
  }

  users(): Observable<string[]> {
    return this.http.get<string[]>(`${this.base}/users`);
  }

  models(): Observable<string[]> {
    return this.http.get<string[]>(`${this.base}/models`);
  }

  manifest(): Observable<ManifestResponse> {
    return this.http.get<ManifestResponse>(`${this.base}/manifest`);
  }

  metrics(
    from: string,
    to: string,
    users?: string[],
    models?: string[],
  ): Observable<MetricsResponse> {
    let params = new HttpParams().set('from', from).set('to', to);
    if (users && users.length > 0) params = params.set('users', users.join(','));
    if (models && models.length > 0) params = params.set('models', models.join(','));
    return this.http.get<MetricsResponse>(`${this.base}/metrics`, { params });
  }
}
