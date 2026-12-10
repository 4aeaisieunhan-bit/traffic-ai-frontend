// src/app/core/api-error.ts
/** Lấy thông báo lỗi tiếng Việt từ response FastAPI (detail là string hoặc mảng lỗi validate). */
export function apiErrorMessage(err: any, fallback = 'Có lỗi xảy ra'): string {
  const detail = err?.error?.detail;
  if (typeof detail === 'string') return detail;
  if (Array.isArray(detail) && detail.length) {
    return detail.map((d: any) => `${(d.loc || []).slice(1).join('.')}: ${d.msg}`).join('; ');
  }
  return err?.status === 0 ? 'Không kết nối được tới máy chủ backend' : fallback;
}
