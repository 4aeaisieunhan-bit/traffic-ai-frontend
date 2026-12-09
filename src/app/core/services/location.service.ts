// src/app/core/services/location.service.ts
import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';
import { environment } from '../../../environments/environment';

/** Điểm [x, y] theo tỉ lệ 0..1 của khung hình (không phụ thuộc độ phân giải video). */
export type ZonePoint = [number, number];
export type ZoneName = 'bottom' | 'left' | 'straight' | 'right';
/** Các vùng của camera: bottom = làn chờ (xe được theo dõi); left / straight / right = lối ra (hướng đi). */
export type LocationZones = Partial<Record<ZoneName, ZonePoint[]>>;

export interface LocationItem {
  id: number;
  name: string;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  created_at: string;
  video_count: number;
  violation_count: number;
  zones: LocationZones | null;
}

export interface LocationPayload {
  name: string;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}

/** Lấy thông báo lỗi tiếng Việt từ response FastAPI (detail là string hoặc mảng lỗi validate). */
export function apiErrorMessage(err: any, fallback = 'Có lỗi xảy ra'): string {
  const detail = err?.error?.detail;
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail) && detail.length) {
    return detail.map((d: any) => `${(d.loc || []).slice(1).join('.')}: ${d.msg}`).join('; ');
  }
  return err?.status === 0 ? 'Không kết nối được tới máy chủ backend' : fallback;
}

@Injectable({ providedIn: 'root' })
export class LocationService {
  private http = inject(HttpClient);
  private apiUrl = `${environment.apiUrl}/locations`;

  list(): Observable<LocationItem[]> {
    return this.http.get<LocationItem[]>(this.apiUrl);
  }

  create(payload: LocationPayload): Observable<LocationItem> {
    return this.http.post<LocationItem>(this.apiUrl, payload);
  }

  update(id: number, payload: LocationPayload): Observable<LocationItem> {
    return this.http.put<LocationItem>(`${this.apiUrl}/${id}`, payload);
  }

  delete(id: number): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/${id}`);
  }

  get(id: number): Observable<LocationItem> {
    return this.http.get<LocationItem>(`${this.apiUrl}/${id}`);
  }

  saveZones(id: number, zones: LocationZones): Observable<LocationItem> {
    return this.http.put<LocationItem>(`${this.apiUrl}/${id}/zones`, zones);
  }

  /** Xoá toàn bộ vùng đã lưu của địa điểm (phải vẽ lại trước khi phân tích). */
  deleteZones(id: number): Observable<LocationItem> {
    return this.http.delete<LocationItem>(`${this.apiUrl}/${id}/zones`);
  }

  /** 1 khung hình từ video mới nhất của địa điểm (JPEG) để làm nền vẽ vùng ra. */
  sampleFrame(id: number): Observable<Blob> {
    return this.http.get(`${this.apiUrl}/${id}/frame`, { responseType: 'blob' });
  }
}
