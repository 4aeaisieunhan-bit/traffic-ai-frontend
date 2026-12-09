import { ChangeDetectorRef, Component, DestroyRef, OnInit, computed, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { AuthService } from '../../core/services/auth.services';
import {
  ViolationService, ViolationItem, ViolationReview, ViolationStatus, ViolationInfoUpdate,
} from '../../core/services/violation.service';
import { PctPipe } from '../../core/pipes/pct.pipe';
import { MediaService } from '../../core/services/media.service';
import { apiErrorMessage } from '../../core/services/location.service';
import { environment } from '../../../environments/environment';

@Component({
  selector: 'app-violation-detail',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, PctPipe],
  templateUrl: './violation-detail.html',
  styleUrl: './violation-detail.css',
})
export class ViolationDetail implements OnInit {
  private route = inject(ActivatedRoute);
  private violationService = inject(ViolationService);
  private cdr = inject(ChangeDetectorRef);
  private destroyRef = inject(DestroyRef);
  staticUrl = environment.staticUrl;
  /** Mở / tải ảnh gốc qua blob (link thẳng tới backend bị 401 khi frontend và backend khác tên miền). */
  readonly media = inject(MediaService);
  private router = inject(Router);
  private auth = inject(AuthService);
  /** Xoá hồ sơ: chỉ quản trị viên. */
  isAdmin = computed(() => this.auth.currentUser()?.role === 'admin');
  deleting = false;

  violationId = 0;
  violation: ViolationItem | null = null;
  reviews: ViolationReview[] = [];
  reviewNote = '';
  loading = true;
  loadError = '';
  actionMessage = '';

  // ── Sửa thông tin hồ sơ (khi AI đọc sai biển số, nhận sai loại xe / hành vi) ──
  readonly vehicleTypeOptions = ['Xe máy', 'Ô tô', 'Xe tải', 'Xe buýt', 'Xe đạp', 'Xe container', 'Xe cứu hỏa'];
  violationTypes: { id: number; name: string }[] = [];
  editing = false;
  savingEdit = false;
  editError = '';
  editForm = { license_plate: '', vehicle_type: '', vehicle_color: '', violation_type_id: 0, note: '' };

  /** Xoá hồ sơ (VD: AI nhận nhầm) cùng ảnh bằng chứng và lịch sử duyệt. */
  deleteRecord(): void {
    if (!this.violation || this.deleting) return;
    if (!confirm(`Xoá vĩnh viễn hồ sơ ${this.violation.violation_code}? Ảnh bằng chứng và lịch sử duyệt cũng bị xoá.`)) return;
    this.deleting = true;
    this.violationService.deleteViolation(this.violation.id).subscribe({
      next: () => this.router.navigate(['/admin/violations']),
      error: (err) => {
        this.deleting = false;
        alert(err?.error?.detail || 'Không xoá được hồ sơ');
        this.cdr.markForCheck();
      },
    });
  }

  startEdit(): void {
    const v = this.violation;
    if (!v) return;
    this.editForm = {
      license_plate: v.license_plate,
      vehicle_type: v.vehicle_type ?? '',
      vehicle_color: v.vehicle_color ?? '',
      violation_type_id: this.violationTypes.find((t) => t.name === v.violation_type)?.id ?? 0,
      note: '',
    };
    this.editError = '';
    this.editing = true;
    if (!this.violationTypes.length) this.loadViolationTypes();
  }

  cancelEdit(): void {
    this.editing = false;
    this.editError = '';
  }

  saveEdit(): void {
    const v = this.violation;
    if (!v || this.savingEdit) return;
    const f = this.editForm;
    const plate = f.license_plate.trim().toUpperCase();
    if (!plate) {
      this.editError = 'Biển số không được để trống';
      return;
    }
    // Chỉ gửi trường thật sự thay đổi
    const changes: ViolationInfoUpdate = {};
    if (plate !== v.license_plate) changes.license_plate = plate;
    if (f.vehicle_type.trim() !== (v.vehicle_type ?? '')) changes.vehicle_type = f.vehicle_type.trim() || null;
    if (f.vehicle_color.trim() !== (v.vehicle_color ?? '')) changes.vehicle_color = f.vehicle_color.trim() || null;
    const currentTypeId = this.violationTypes.find((t) => t.name === v.violation_type)?.id;
    if (f.violation_type_id && f.violation_type_id !== currentTypeId) changes.violation_type_id = f.violation_type_id;
    if (!Object.keys(changes).length) {
      this.editError = 'Chưa có thông tin nào thay đổi';
      return;
    }
    changes.note = f.note.trim() || null;

    this.savingEdit = true;
    this.editError = '';
    this.violationService.updateInfo(v.id, changes).subscribe({
      next: (updated) => {
        if (updated.id !== this.violationId) return;   // đã chuyển sang hồ sơ khác
        this.violation = updated;
        this.savingEdit = false;
        this.editing = false;
        this.loadReviews();
        this.flash('Đã lưu thông tin hồ sơ');
      },
      error: (err) => {
        this.savingEdit = false;
        this.editError = err?.error?.detail || 'Không lưu được thông tin hồ sơ';
        this.cdr.markForCheck();
      },
    });
  }

  private loadViolationTypes(): void {
    this.violationService.getFilterOptions().subscribe({
      next: (opts) => {
        this.violationTypes = opts.violation_types.map((t) => ({ id: t.id, name: t.name }));
        if (this.editing && !this.editForm.violation_type_id) {
          this.editForm.violation_type_id = this.violationTypes.find((t) => t.name === this.violation?.violation_type)?.id ?? 0;
        }
        this.cdr.markForCheck();
      },
      error: () => { this.editError = 'Không tải được danh sách loại vi phạm'; this.cdr.markForCheck(); },
    });
  }

  private flash(msg: string): void {
    this.actionMessage = msg;
    this.cdr.markForCheck();
    setTimeout(() => { if (this.actionMessage === msg) { this.actionMessage = ''; this.cdr.markForCheck(); } }, 3000);
  }

  ngOnInit(): void {
    // Theo dõi paramMap thay vì đọc snapshot 1 lần: Angular DÙNG LẠI component khi chỉ đổi :id
    // (VD bấm thông báo của hồ sơ khác ngay trên trang này, hoặc Back/Forward giữa 2 hồ sơ).
    this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((params) => {
      this.showRecord(Number(params.get('id')));
    });
    this.loadViolationTypes();
  }

  /** Chuyển sang hồ sơ khác: xoá trạng thái của hồ sơ cũ rồi tải hồ sơ mới. */
  private showRecord(id: number): void {
    this.violationId = id;
    this.violation = null;
    this.reviews = [];
    this.reviewNote = '';
    this.actionMessage = '';
    this.editing = false;
    this.editError = '';
    this.deleting = false;
    this.loadError = '';
    if (!Number.isInteger(id) || id <= 0) {
      this.loading = false;
      this.loadError = 'Mã hồ sơ không hợp lệ';
      this.cdr.markForCheck();
      return;
    }
    this.loadDetail();
  }

  loadDetail(): void {
    const id = this.violationId;
    this.loading = true;
    this.loadError = '';
    this.violationService.getViolationById(id).subscribe({
      next: (data) => {
        if (id !== this.violationId) return;          // kết quả của hồ sơ trước về muộn
        this.violation = data;
        this.loading = false;
        this.cdr.markForCheck();
      },
      error: (err) => {
        if (id !== this.violationId) return;
        console.error('Lỗi tải chi tiết vi phạm:', err);
        this.loading = false;
        this.loadError = err?.status === 404
          ? 'Không tìm thấy hồ sơ vi phạm này (có thể đã bị xoá).'
          : apiErrorMessage(err, 'Không tải được hồ sơ vi phạm');
        this.cdr.markForCheck();
      },
    });
    this.loadReviews();
  }

  loadReviews(): void {
    const id = this.violationId;
    this.violationService.getReviews(id).subscribe({
      next: (data) => {
        if (id !== this.violationId) return;
        this.reviews = data;
        this.cdr.markForCheck();
      },
      error: (err) => console.error('Lỗi tải lịch sử duyệt:', err),
    });
  }

  updateStatus(newStatus: ViolationStatus): void {
    if (!this.violation) return;
    this.violationService.updateStatus(this.violation.id, newStatus, this.reviewNote.trim()).subscribe({
      next: (updated) => {
        if (updated.id !== this.violationId) return;   // đã chuyển sang hồ sơ khác
        this.violation = updated;
        this.reviewNote = '';
        this.loadReviews();
        this.actionMessage = `Đã cập nhật trạng thái hồ sơ: ${newStatus}`;
        this.cdr.markForCheck();
        setTimeout(() => {
          this.actionMessage = '';
          this.cdr.markForCheck();
        }, 3000);
      },
      error: (err) => alert('Lỗi khi cập nhật trạng thái: ' + (err?.error?.detail || err.message)),
    });
  }
}
