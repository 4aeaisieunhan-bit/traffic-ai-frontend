import { ApplicationRef, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';
import { environment } from '../../../environments/environment';
import { authGuard } from '../guards/auth.guard';
import { authInterceptor } from './auth.interceptor';

describe('authInterceptor', () => {
  let http: HttpClient;
  let backend: HttpTestingController;

  beforeEach(() => {
    sessionStorage.setItem('traffic_ai_token', 'tok-123');
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        provideRouter([]),
      ],
    });
    http = TestBed.inject(HttpClient);
    backend = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    backend.verify();
    sessionStorage.clear();
  });

  it('adds the bearer token to API requests', () => {
    http.get(`${environment.apiUrl}/auth/me`).subscribe();
    const req = backend.expectOne(`${environment.apiUrl}/auth/me`);
    expect(req.request.headers.get('Authorization')).toBe('Bearer tok-123');
    expect(req.request.withCredentials).toBe(true);
    req.flush({});
  });

  it('adds the bearer token to backend media requests (/static/...)', () => {
    const url = `${environment.staticUrl}/static/evidence/evid_abc_1.jpg`;
    http.get(url, { responseType: 'blob' }).subscribe();
    const req = backend.expectOne(url);
    expect(req.request.headers.get('Authorization')).toBe('Bearer tok-123');
    req.flush(new Blob());
  });

  it('does not send the token to other hosts', () => {
    http.get('https://example.com/data.json').subscribe();
    const req = backend.expectOne('https://example.com/data.json');
    expect(req.request.headers.has('Authorization')).toBe(false);
    req.flush({});
  });
});

@Component({ template: '' })
class Blank {}

describe('authInterceptor: token hết hạn khi mở thẳng một trang', () => {
  afterEach(() => sessionStorage.clear());

  it('keeps the page being opened as returnUrl (not "/")', async () => {
    sessionStorage.setItem('traffic_ai_token', 'expired-token');
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([authInterceptor])),
        provideHttpClientTesting(),
        provideRouter([
          { path: 'login', component: Blank },
          { path: 'admin/violations/:id', component: Blank, canActivate: [authGuard] },
        ]),
      ],
    });
    const router = TestBed.inject(Router);
    const backend = TestBed.inject(HttpTestingController);

    const navigation = router.navigateByUrl('/admin/violations/5');
    await new Promise((r) => setTimeout(r));          // guard chạy -> gọi /auth/me
    backend.expectOne(`${environment.apiUrl}/auth/me`).flush(null, { status: 401, statusText: 'Unauthorized' });
    await navigation;
    await TestBed.inject(ApplicationRef).whenStable();

    const url = router.parseUrl(router.url);
    expect(url.root.children['primary']?.segments.map((s) => s.path)).toEqual(['login']);
    expect(url.queryParams['returnUrl']).toBe('/admin/violations/5');
    expect(url.queryParams['expired']).toBe('1');
  });
});
