import { ChangeDetectorRef, Component, ElementRef, OnDestroy, OnInit, ViewChild, computed, effect, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { AnalyzeService, OutputVideoDetails, SampleVideoInfo } from '../core/services/analyze.service';
import { ANALYSIS_STEPS, AnalysisSessionService } from '../core/services/analysis-session.service';
import { PctPipe } from '../core/pipes/pct.pipe';
import { AuthService } from '../core/services/auth.services';
import { ViolationItem, ViolationService } from '../core/services/violation.service';
import { apiErrorMessage } from '../core/api-error';
import { LocationItem, LocationService } from '../core/services/location.service';
import { ZONE_DEFS, ZoneEditor } from '../locations/zone-editor/zone-editor';
import { environment } from '../../environments/environment';

const ALLOWED_EXTS = ['.mp4', '.mov', '.avi', '.mkv', '.webm', '.m4v'];
const MAX_FILE_SIZE = 2 * 1024 * 1024 * 1024; // 2GB
@Component({
  selector: 'app-video-analysis',
  standalone: true,
  imports: [CommonModule, RouterLink, FormsModule, PctPipe, ZoneEditor],
  templateUrl: './video-analysis.html',
  styleUrl: './video-analysis.css',
})
export class VideoAnalysis implements OnInit, OnDestroy {
  private analyzeService = inject(AnalyzeService);
  private locationService = inject(LocationService);
  private auth = inject(AuthService);
  private violationService = inject(ViolationService);
  private route = inject(ActivatedRoute);
  readonly adminOnlyHint = 'Chỉ tài khoản quản trị viên mới được xoá';
  readonly isAdmin = computed(() => this.auth.currentUser()?.role === 'admin');
  // Phiên phân tích sống ở cấp ứng dụng: chuyển trang KHÔNG làm mất upload / tiến độ / kết quả
  readonly session = inject(AnalysisSessionService);
  // App chạy zoneless (không có zone.js) nên phải báo Angular cập nhật view sau mỗi callback bất đồng bộ
  private cdr = inject(ChangeDetectorRef);

  // Khung tiến trình: tự cuộn tới khi bắt đầu phân tích
  @ViewChild('progressPanel') progressPanel?: ElementRef<HTMLElement>;
  @ViewChild('locationBox') locationBox?: ElementRef<HTMLElement>;
  locationAttention = false;   // nháy viền khung địa điểm khi bấm phân tích mà chưa chọn
  readonly steps = ANALYSIS_STEPS;

  private readonly defaultVideoUrl = `${environment.apiUrl}/analyze/video/output`;
  staticUrl = environment.staticUrl;

  selectedFile: File | null = null;
  selectedFileName = '';
  selectedFileSize = '';
  fileError = '';

  outputDetails: OutputVideoDetails | null = null;
  loadingDetails = true;

  // Xoá video kết quả (lần phân tích gần nhất) - chỉ quản trị viên
  deleting = false;
  deletingViolationId: number | null = null;
  deleteMessage = '';
  deleteOk = false;
  private messageTimer: ReturnType<typeof setTimeout> | null = null;

  // Video mẫu trên máy chủ: không có trong Git nên có thể không tồn tại -> ẩn lựa chọn
  sample: SampleVideoInfo | null = null;
  usingSample = false;

  // Địa điểm quay video - bắt buộc khi upload file
  locations: LocationItem[] = [];
  selectedLocationId: number | null = null;
  showNewLocation = false;
  newLocationName = '';
  newLocationAddress = '';
  locationError = '';
  savingLocation = false;

  // ── Trạng thái phiên phân tích (đọc từ service; template giữ nguyên tên cũ) ──
  get phase() { return this.session.phase(); }
  get taskId() { return this.session.taskId(); }
  get taskStatus() { return this.session.taskStatus(); }
  get errorMessage() { return this.session.errorMessage(); }
  get cancelling() { return this.session.cancelling(); }
  get cancelled() { return this.session.cancelled(); }
  get isBusy() { return this.session.isBusy(); }
  get currentStep() { return this.session.currentStep(); }
  get displayPercent() { return this.session.displayPercent(); }
  get statusText() { return this.session.statusText(); }
  get elapsedText() { return this.session.elapsedText(); }
  get etaText() { return this.session.etaText(); }
  get videoUrl() { return this.session.resultVideoUrl() || this.defaultVideoUrl; }

  constructor() {
    // Một lần phân tích vừa hoàn tất (kể cả khi người dùng ở trang khác lúc đó) -> tải lại kết quả mới nhất
    let lastCompleted = this.session.completedCount();
    effect(() => {
      const n = this.session.completedCount();
      if (n !== lastCompleted) {
        lastCompleted = n;
        this.loadOutputDetails();
      }
    });
  }

  private scrollToProgress(): void {
    setTimeout(() => this.progressPanel?.nativeElement.scrollIntoView({ behavior: 'smooth', block: 'center' }), 100);
  }

  /**
   * Chỉ hiện kết quả của lần phân tích VỪA CHẠY trong phiên này. Trước đây trang tự phát video của lần phân tích
   * gần nhất trong CSDL (kể cả của lần trước / người khác) dù người dùng chưa upload gì -> gây nhầm lẫn.
   */
  get hasCurrentResult(): boolean {
    return this.phase === 'completed' && !!this.taskId && this.outputDetails?.latest_task?.task_id === this.taskId;
  }

  /** Mọi lần phân tích (upload hay video mẫu) đều phải chọn địa điểm. */
  get needsLocation(): boolean {
    return this.selectedLocationId === null;
  }

  // ── Vùng giám sát: bắt buộc vẽ (làn chờ + lối ra) cho TỪNG video trước khi phân tích ──
  zoneEditorOpen = false;
  zoneMessage = '';
  /** "địa điểm|video" đã được vẽ vùng trong phiên này. Đổi video / địa điểm -> phải vẽ lại. */
  private zonesDrawnFor: string | null = null;

  /** Định danh video đang chọn: file từ máy (tên + cỡ + ngày sửa) hoặc video mẫu. */
  get videoKey(): string | null {
    if (this.selectedFile) return `file:${this.selectedFile.name}|${this.selectedFile.size}|${this.selectedFile.lastModified}`;
    return this.usingSample ? 'sample' : null;
  }

  private get zoneKey(): string {
    return `${this.selectedLocationId}|${this.videoKey}`;
  }

  get selectedLocation(): LocationItem | undefined {
    return this.locations.find((l) => l.id === this.selectedLocationId);
  }

  /** Đã chọn địa điểm nhưng CHƯA vẽ vùng cho video đang chọn -> chưa phân tích được. */
  get needsZones(): boolean {
    return this.selectedLocationId !== null && this.zonesDrawnFor !== this.zoneKey;
  }

  /** VD "Làn chờ · Rẽ trái · Đi thẳng". */
  get zoneSummary(): string {
    const zones = this.selectedLocation?.zones;
    return zones ? ZONE_DEFS.filter((d) => zones[d.key]?.length).map((d) => d.label).join(' · ') : '';
  }

  /** Mở trình vẽ vùng ngay trên trang (luôn trống); ảnh nền là khung hình của video đang chọn. */
  openZoneEditor(): void {
    if (this.isBusy || this.selectedLocationId === null || this.videoKey === null) return;
    this.zoneMessage = '';
    this.zoneEditorOpen = true;
  }

  deletingZones = false;

  /** Xoá vùng đã lưu của địa điểm (VD camera đổi góc) -> bắt buộc vẽ lại trước khi phân tích. */
  deleteZones(): void {
    const loc = this.selectedLocation;
    if (!loc?.zones || this.isBusy || this.deletingZones) return;
    if (!confirm(`Xóa vùng giám sát của địa điểm "${loc.name}"? Phải vẽ lại trước khi phân tích.`)) return;
    this.deletingZones = true;
    this.locationService.deleteZones(loc.id).subscribe({
      next: (updated) => {
        this.locations = this.locations.map((l) => (l.id === updated.id ? updated : l));
        this.deletingZones = false;
        this.zoneMessage = '';
        this.zonesDrawnFor = null;
        this.cdr.markForCheck();
      },
      error: (err) => {
        this.deletingZones = false;
        this.locationError = apiErrorMessage(err, 'Không xóa được vùng giám sát');
        this.cdr.markForCheck();
      },
    });
  }

  onZonesSaved(loc: LocationItem): void {
    this.locations = this.locations.map((l) => (l.id === loc.id ? loc : l));
    this.zoneEditorOpen = false;
    this.zonesDrawnFor = this.zoneKey;
    this.zoneMessage = 'Đã vẽ vùng cho video này';
    this.cdr.markForCheck();
  }

  ngOnInit(): void {
    this.loadOutputDetails();
    // ?location=ID: quay về từ trang vẽ vùng -> chọn sẵn địa điểm vừa vẽ
    const locationParam = Number(this.route.snapshot.queryParamMap.get('location'));
    this.loadLocations(locationParam > 0 ? locationParam : undefined);
    this.loadSample();
    this.session.resume();   // vừa tải lại trang (F5) mà backend đang phân tích -> hiện lại tiến trình
    if (this.session.phase() !== 'idle' && !this.selectedFileName) this.selectedFileName = this.session.fileName();
  }

  ngOnDestroy(): void {
    if (this.messageTimer) clearTimeout(this.messageTimer);
    // Rời trang sau khi đã xem kết quả -> lần sau vào lại là trang mới; đang phân tích thì vẫn giữ tiến trình
    this.session.leavePage();
  }

  loadLocations(selectId?: number): void {
    this.locationService.list().subscribe({
      next: (data) => {
        this.locations = data;
        if (selectId !== undefined) this.selectedLocationId = selectId;
        this.cdr.markForCheck();
      },
      error: (err) => {
        this.locationError = apiErrorMessage(err, 'Không tải được danh sách địa điểm');
        this.cdr.markForCheck();
      },
    });
  }

  private loadSample(): void {
    this.analyzeService.getSampleVideo().subscribe({
      next: (info) => {
        this.sample = info;
        this.cdr.markForCheck();
      },
      error: () => {
        this.sample = { available: false };
        this.cdr.markForCheck();
      },
    });
  }

  /** '3840x2160 · 21 giây' từ thông tin video mẫu. */
  get sampleDescription(): string {
    const s = this.sample;
    if (!s?.available) return '';
    const parts = [];
    if (s.width && s.height) parts.push(`${s.width}x${s.height}`);
    if (s.duration_sec) parts.push(`${Math.round(s.duration_sec)} giây`);
    if (s.file_size_mb) parts.push(`${s.file_size_mb} MB`);
    return parts.join(' · ');
  }

  addLocation(): void {
    const name = this.newLocationName.trim();
    if (!name || this.savingLocation) return;
    this.savingLocation = true;
    this.locationError = '';
    this.locationService.create({ name, address: this.newLocationAddress.trim() || null }).subscribe({
      next: (loc) => {
        this.savingLocation = false;
        this.showNewLocation = false;
        this.newLocationName = '';
        this.newLocationAddress = '';
        this.loadLocations(loc.id);
      },
      error: (err) => {
        this.savingLocation = false;
        this.locationError = apiErrorMessage(err, 'Không thêm được địa điểm');
        this.cdr.markForCheck();
      },
    });
  }

  loadOutputDetails(): void {
    this.loadingDetails = true;
    this.analyzeService.getOutputDetails().subscribe({
      next: (data) => {
        this.outputDetails = data;
        this.loadingDetails = false;
        this.cdr.markForCheck();
      },
      error: (err) => {
        console.error('Lỗi tải chi tiết video output:', err);
        this.loadingDetails = false;
        this.cdr.markForCheck();
      },
    });
  }

  /** Nút "Làm mới": bỏ video đang chọn, xoá kết quả phiên đã kết thúc, tải lại kết quả / địa điểm / video mẫu. */
  refresh(): void {
    if (!this.isBusy) {
      this.clearSelection();
      this.session.reset();
      this.locationError = '';
      this.locationAttention = false;
    }
    this.loadOutputDetails();
    this.loadLocations();
    this.loadSample();
  }

  /** Bỏ video đã chọn (file từ máy hoặc video mẫu). */
  clearSelection(): void {
    if (this.isBusy) return;
    this.selectedFile = null;
    this.usingSample = false;
    this.selectedFileName = '';
    this.selectedFileSize = '';
    this.fileError = '';
    this.cdr.markForCheck();
  }

  /** Xoá lần phân tích gần nhất cùng video kết quả, ảnh bằng chứng và hồ sơ vi phạm (quản trị viên). */
  deleteCurrentResult(): void {
    const task = this.outputDetails?.latest_task;
    if (!task || !this.hasCurrentResult || !this.isAdmin() || this.deleting || this.isBusy) return;
    const n = this.outputDetails?.violations.length ?? task.violations_detected;
    const msg = `Xoá vĩnh viễn video kết quả "${task.video_name ?? task.task_id}"?

`
      + `Sẽ xoá: ${n} hồ sơ vi phạm, ảnh bằng chứng và video kết quả của lần phân tích này. `
      + 'Video gốc cũng bị xoá nếu không còn lần phân tích nào dùng.';
    if (!confirm(msg)) return;
    this.deleting = true;
    this.analyzeService.deleteTask(task.task_id).subscribe({
      next: () => {
        this.deleting = false;
        this.session.reset();
        this.showDeleteMessage('Đã xoá video kết quả và toàn bộ kết quả của lần phân tích.', true);
        this.loadOutputDetails();
      },
      error: (err) => {
        this.deleting = false;
        this.showDeleteMessage(apiErrorMessage(err, 'Không xoá được video kết quả'), false);
      },
    });
  }

  /** Xoá 1 hồ sơ vi phạm của lần phân tích vừa chạy (quản trị viên). */
  deleteViolation(v: ViolationItem): void {
    if (!this.isAdmin() || this.deletingViolationId !== null) return;
    if (!confirm(`Xoá hồ sơ vi phạm ${v.violation_code} (biển số ${v.license_plate})? Ảnh bằng chứng cũng bị xoá.`)) return;
    this.deletingViolationId = v.id;
    this.violationService.deleteViolation(v.id).subscribe({
      next: () => {
        this.deletingViolationId = null;
        if (this.outputDetails) {
          this.outputDetails = { ...this.outputDetails, violations: this.outputDetails.violations.filter((x) => x.id !== v.id) };
        }
        const st = this.session.taskStatus();
        if (st) {
          this.session.taskStatus.set({
            ...st,
            violations: st.violations?.filter((x) => x.id !== v.id),
            violations_detected: Math.max(0, st.violations_detected - 1),
          });
        }
        this.showDeleteMessage(`Đã xoá hồ sơ vi phạm ${v.violation_code}.`, true);
      },
      error: (err) => {
        this.deletingViolationId = null;
        this.showDeleteMessage(apiErrorMessage(err, 'Không xoá được hồ sơ vi phạm'), false);
      },
    });
  }

  private showDeleteMessage(msg: string, ok: boolean): void {
    this.deleteMessage = msg;
    this.deleteOk = ok;
    this.cdr.markForCheck();
    if (this.messageTimer) clearTimeout(this.messageTimer);
    this.messageTimer = setTimeout(() => { this.deleteMessage = ''; this.cdr.markForCheck(); }, 5000);
  }

  onFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    // Reset để chọn lại cùng 1 file vẫn kích hoạt sự kiện change
    input.value = '';
    if (!file) return;

    this.fileError = '';
    const ext = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
    if (!ALLOWED_EXTS.includes(ext)) {
      this.fileError = `Định dạng "${ext}" không được hỗ trợ. Chỉ chấp nhận: ${ALLOWED_EXTS.join(', ')}`;
      return;
    }
    if (file.size > MAX_FILE_SIZE) {
      this.fileError = 'File vượt quá dung lượng tối đa 2GB';
      return;
    }

    this.selectedFile = file;
    this.usingSample = false;
    this.selectedFileName = file.name;
    this.selectedFileSize = this.formatSize(file.size);
  }

  selectSampleVideo(): void {
    if (!this.sample?.available) return;
    this.selectedFile = null;
    this.usingSample = true;
    this.fileError = '';
    this.selectedFileName = this.sample.name ?? '';
    this.selectedFileSize = 'video mẫu có sẵn trên máy chủ';
  }

  startAnalysis(): void {
    if (this.isBusy) return;
    if (!this.selectedFile && !this.usingSample) {
      this.fileError = this.sample?.available
        ? 'Vui lòng chọn video từ máy tính hoặc bấm "Dùng video mẫu"'
        : 'Vui lòng chọn video từ máy tính';
      this.cdr.markForCheck();
      return;
    }
    if (this.needsLocation) {
      // Hướng dẫn rõ ràng thay vì "bấm không có phản ứng"
      this.locationError = this.locations.length
        ? 'Vui lòng chọn địa điểm quay video trong danh sách trước khi phân tích'
        : 'Chưa có địa điểm nào: nhập tên địa điểm vào ô phía trên rồi bấm "Lưu & chọn", sau đó bấm Bắt Đầu Phân Tích lại';
      if (!this.locations.length) this.showNewLocation = true;
      this.locationAttention = false;
      this.cdr.markForCheck();
      setTimeout(() => {
        this.locationAttention = true;   // bật lại class để animation chạy lại mỗi lần bấm
        this.cdr.markForCheck();
        const box = this.locationBox?.nativeElement;
        box?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        (box?.querySelector(this.locations.length ? '#location-select' : 'input') as HTMLElement | null)?.focus({ preventScroll: true });
      }, 30);
      return;
    }
    this.locationAttention = false;
    this.locationError = '';
    if (this.needsZones) {
      this.openZoneEditor();       // bắt buộc vẽ vùng trước khi phân tích
      return;
    }
    // Không gửi file = backend dùng video mẫu
    this.session.start(this.selectedFile || undefined, this.selectedLocationId, this.selectedFileName);
    this.scrollToProgress();
  }

  /** Huỷ lần phân tích đang chờ / đang chạy trên máy chủ. */
  cancelAnalysis(): void {
    if (this.phase !== 'analyzing' || this.cancelling) return;
    if (!confirm('Huỷ lần phân tích này? Kết quả dở dang sẽ bị loại bỏ.')) return;
    this.session.cancelAnalysis((msg) => alert(msg));
  }

  cancelUpload(): void {
    this.session.cancelUpload();
  }

  private formatSize(bytes: number): string {
    return bytes >= 1024 * 1024 * 1024
      ? `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
      : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  /** Số vi phạm của lần phân tích gần nhất theo trạng thái duyệt. */
  latestRunCount(status: string): number {
    return this.outputDetails?.violations.filter((v) => v.status === status).length ?? 0;
  }

  getModelKeys(): string[] {
    return this.outputDetails?.model_stats ? Object.keys(this.outputDetails.model_stats) : [];
  }
}
