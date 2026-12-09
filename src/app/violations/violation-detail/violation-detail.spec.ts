import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { environment } from '../../../environments/environment';
import { ViolationDetail } from './violation-detail';

const api = `${environment.apiUrl}/violations`;

function record(id: number) {
  return {
    id, violation_code: `VP-${id}`, task_id: 'task1', video_id: 1, video_source: 'a.mp4', location: 'Ngã tư',
    license_plate: `30A-0000${id}`, vehicle_type: 'Ô tô', vehicle_color: null, violation_type: 'Vượt đèn đỏ',
    violation_type_code: 'RED_LIGHT', ai_reason: null, track_id: id, frame_index: 1, video_time_sec: 1,
    occurred_at: '2026-01-01T00:00:00', time_str: '00:00:00', date_str: '01/01/2026', video_time: '00:01.0s',
    confidence_overall: null, confidence_vehicle: null, confidence_light: null, confidence_plate: null,
    status: 'Chưa xử lý', evidence_image: null, plate_crop_image: null, subject_crop_image: null,
    created_at: '2026-01-01T00:00:00',
  };
}

describe('ViolationDetail', () => {
  let component: ViolationDetail;
  let fixture: ComponentFixture<ViolationDetail>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ViolationDetail],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([{ path: 'admin/violations/:id', component: ViolationDetail }]),
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(ViolationDetail);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('shows an error instead of loading record #1 when the id is invalid', () => {
    // Tạo ngoài router -> không có :id
    expect(component.loadError).toBe('Mã hồ sơ không hợp lệ');
    expect(component.violation).toBeNull();
  });

  it('loads the new record when only :id changes (Angular reuses the component)', async () => {
    const http = TestBed.inject(HttpTestingController);
    const harness = await RouterTestingHarness.create();

    const first = await harness.navigateByUrl('/admin/violations/3', ViolationDetail);
    http.expectOne(`${api}/3`).flush(record(3));
    http.expectOne(`${api}/3/reviews`).flush([]);
    await harness.fixture.whenStable();
    expect(first.violation?.id).toBe(3);

    const second = await harness.navigateByUrl('/admin/violations/5', ViolationDetail);
    expect(second).toBe(first);
    http.expectOne(`${api}/5`).flush(record(5));
    http.expectOne(`${api}/5/reviews`).flush([]);
    await harness.fixture.whenStable();

    expect(second.violation?.id).toBe(5);
    expect(harness.routeNativeElement?.textContent).toContain('VP-5');
  });

  it('ignores a late response for the previous record', async () => {
    const http = TestBed.inject(HttpTestingController);
    const harness = await RouterTestingHarness.create();

    const page = await harness.navigateByUrl('/admin/violations/3', ViolationDetail);
    const stale = http.expectOne(`${api}/3`);
    await harness.navigateByUrl('/admin/violations/5', ViolationDetail);
    http.expectOne(`${api}/5`).flush(record(5));
    stale.flush(record(3));                 // về sau hồ sơ 5
    await harness.fixture.whenStable();

    expect(page.violation?.id).toBe(5);
  });
});
