// Gắn "Authorization: Bearer <token>" vào mọi request tới backend.
// Server trả 401 (token hết hạn / bị thu hồi) -> xóa phiên và chuyển về trang đăng nhập.
import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { catchError, throwError } from 'rxjs';
import { environment } from '../../../environments/environment';
import { AuthService } from '../services/auth.services';

export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const auth = inject(AuthService);
  const router = inject(Router);

  // API + file media của backend (/static/...): backend chấp nhận Bearer cho cả hai (xem MediaService)
  const isApi = req.url.startsWith(environment.apiUrl) || req.url.startsWith(`${environment.staticUrl}/static/`);
  const token = auth.getToken();
  // withCredentials: để trình duyệt nhận / gửi cookie HttpOnly dùng cho ảnh bằng chứng & video (<img>, <video>)
  const authReq = isApi
    ? req.clone({ withCredentials: true, ...(token ? { setHeaders: { Authorization: `Bearer ${token}` } } : {}) })
    : req;

  return next(authReq).pipe(
    catchError((err: HttpErrorResponse) => {
      // Sai mật khẩu khi đăng nhập cũng là 401 -> để trang login tự hiển thị lỗi
      const isAuthEndpoint = req.url.startsWith(`${environment.apiUrl}/auth/login`);
      if (isApi && err.status === 401 && !isAuthEndpoint) {
        auth.clearSession();
        // Đang điều hướng (VD mở thẳng /admin/violations/5 khi token đã hết hạn: guard gọi /auth/me) thì router.url
        // vẫn là trang cũ ('/' lúc vừa tải trang) -> lấy đích của lần điều hướng đó làm returnUrl.
        const nav = router.currentNavigation();
        const returnUrl = nav ? router.serializeUrl(nav.finalUrl ?? nav.extractedUrl) : router.url;
        router.navigate(['/login'], { queryParams: { expired: 1, returnUrl } });
      }
      return throwError(() => err);
    }),
  );
};
