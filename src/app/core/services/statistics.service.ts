// src/app/core/services/statistics.service.ts
import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';

/** Số hồ sơ theo một nhóm (loại vi phạm / loại xe), nhiều nhất trước. */
export interface CountStat {
  name: string;
  count: number;
  percentage: number;
}

export interface DateStat {
  date: string;
  count: number;
}

// null = chưa có số liệu (chưa có lần phân tích nào ghi task_model_stats)
export interface ModelAccuracyStat {
  vehicle: number | null;
  trafficLight: number | null;
  plateOcr: number | null;
}

export interface StatisticsSummary {
  totalViolations: number;
  todayViolations: number;
  confirmedViolations: number;
  pendingApproval: number;
  rejectedViolations: number;
  avgConfidence: number;
  byType: CountStat[];
  byVehicle: CountStat[];
  byDate: DateStat[];
  modelAccuracy: ModelAccuracyStat;
}

@Injectable({
  providedIn: 'root',
})
export class StatisticsService {
  private http = inject(HttpClient);
  private apiUrl = `${environment.apiUrl}/statistics`;

  getSummary(): Observable<StatisticsSummary> {
    return this.http.get<StatisticsSummary>(`${this.apiUrl}/summary`);
  }
}

