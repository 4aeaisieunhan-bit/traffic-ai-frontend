import {
  ChangeDetectorRef, Component, ElementRef, EventEmitter, HostListener, Input, OnDestroy, OnInit, Output, ViewChild, inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { apiErrorMessage } from '../../core/api-error';
import { AnalyzeService } from '../../core/services/analyze.service';
import {
  LocationItem, LocationService, LocationZones, ZoneName, ZonePoint,
} from '../../core/services/location.service';

interface ZoneDef {
  key: ZoneName;
  label: string;
  role: string;
  icon: string;
  color: string;
}

/** Cùng màu với vùng vẽ trên video kết quả (utils/traffic_violation.py ZONE_COLORS). */
export const ZONE_DEFS: ZoneDef[] = [
  { key: 'bottom', label: 'Làn chờ', role: 'Mép trên vẽ đúng trên vạch dừng sơn trên đường', icon: 'bi-box-arrow-in-down', color: '#22d3ee' },
  { key: 'left', label: 'Rẽ trái', role: 'Lối ra bên trái, gồm quay đầu', icon: 'bi-arrow-90deg-left', color: '#60a5fa' },
  { key: 'straight', label: 'Đi thẳng', role: 'Phần giao lộ ngay sau làn chờ', icon: 'bi-arrow-up', color: '#4ade80' },
  { key: 'right', label: 'Rẽ phải', role: 'Lối ra bên phải', icon: 'bi-arrow-90deg-right', color: '#fbbf24' },
];

const CLOSE_RADIUS_PX = 14;     // con trỏ cách điểm đầu <= 14 px -> bấm để khép vùng
// Vùng rẽ cách vùng Đi thẳng quá 2% khung hình: xe rẽ ra khỏi vùng Đi thẳng rồi đi qua khe hở, dễ bị mất dấu
// trước khi tới vùng rẽ -> không xác định được hướng (thử trên 4 video mẫu: bỏ sót các xe rẽ trái khi đèn đỏ).
const MAX_TURN_GAP = 0.02;
// Vùng rẽ được ƯU TIÊN hơn vùng Đi thẳng (utils/traffic_violation.py) nên 2 loại này được phép chồng lên nhau.
const MAY_OVERLAP = new Set(['straight-left', 'straight-right', 'left-straight', 'right-straight']);

const MAX_ZOOM = 8;             // phóng to tối đa 800%
const ZOOM_STEP = 1.5;          // mỗi lần bấm nút / phím +, -
// Đang phóng to, đỉnh nằm ngoài khung nhìn thì ẩn (tránh đỉnh "lơ lửng" ở lề quanh ảnh). Chừa 2 px cho đỉnh nằm
// đúng mép ảnh (sai số làm tròn) — vẫn hiện và bấm được như khi không phóng to.
const VIEW_MARGIN_PX = 2;

type Pt = { x: number; y: number };

/**
 * Vẽ các vùng cho camera của một địa điểm: làn chờ + lối ra rẽ trái / đi thẳng / rẽ phải.
 * Dùng ở 2 nơi: trang riêng /admin/locations/:id/zones, và hộp thoại trong trang Phân tích video (embedded)
 * với ảnh nền lấy từ chính video người dùng vừa chọn.
 * Điểm lưu theo tỉ lệ 0..1 của khung hình; SVG vẽ theo pixel màn hình (đo bằng ResizeObserver) để
 * nét, đỉnh và nét đứt có kích thước cố định ở mọi cỡ màn hình.
 * Phóng to: chỉ ảnh nền được scale bằng CSS; điểm được quy đổi tỉ lệ -> màn hình qua sx()/sy() nên nét vẽ, đỉnh,
 * nhãn vẫn giữ kích thước cố định ở mọi mức phóng to.
 */
@Component({
  selector: 'app-zone-editor',
  standalone: true,
  imports: [CommonModule, RouterLink],
  templateUrl: './zone-editor.html',
  styleUrl: './zone-editor.css',
})
export class ZoneEditor implements OnInit, OnDestroy {
  private route = inject(ActivatedRoute);
  private locationService = inject(LocationService);
  private analyzeService = inject(AnalyzeService);

  /** Địa điểm cần vẽ; bỏ trống = lấy từ đường dẫn /admin/locations/:id/zones. */
  @Input() locationId?: number;
  /** Video người dùng đã chọn ở trang Phân tích -> chụp khung hình làm nền. */
  @Input() sourceFile: File | null = null;
  /** Người dùng chọn "Dùng video mẫu" -> lấy khung hình video mẫu trên máy chủ. */
  @Input() useSample = false;
  /** Hiển thị trong hộp thoại (trang Phân tích): lưu xong phát sự kiện saved thay vì ở lại trang. */
  @Input() embedded = false;
  @Output() saved = new EventEmitter<LocationItem>();
  @Output() closed = new EventEmitter<void>();
  private cdr = inject(ChangeDetectorRef);

  readonly zoneDefs = ZONE_DEFS;
  location: LocationItem | null = null;
  zones: Record<ZoneName, ZonePoint[]> = { bottom: [], left: [], straight: [], right: [] };
  active: ZoneName = 'bottom';
  /** true: đang đặt điểm cho vùng đang chọn (bấm chỗ trống = thêm điểm, bấm điểm đầu = khép).
   *  false: vùng đã khép -> bấm chỗ trống không thêm điểm, chỉ kéo đỉnh để chỉnh. */
  drawing = false;
  /** Vùng vừa được khép -> chạy hiệu ứng "khóa" 1 lần. */
  flashKey: ZoneName | null = null;

  imageUrl: string | null = null;
  /** Ảnh nền đang lấy từ đâu (tên file / video mẫu / video đã tải lên) — hiện trên thanh công cụ. */
  imageSource = '';
  scanId = 0;                     // đổi mỗi lần có ảnh mới -> chạy lại hiệu ứng quét
  showGrid = true;
  loadingFrame = false;
  saving = false;
  errorMessage = '';
  successMessage = '';

  /** Kích thước vùng vẽ trên màn hình (px). */
  w = 0;
  h = 0;
  cursor: Pt | null = null;       // tỉ lệ 0..1
  /** Mức phóng to (1 = vừa khung) và độ dời của ảnh so với góc trên trái khung vẽ (px màn hình, <= 0). */
  zoom = 1;
  panX = 0;
  panY = 0;
  readonly maxZoom = MAX_ZOOM;
  readonly zoomStep = ZOOM_STEP;
  readonly viewMargin = VIEW_MARGIN_PX;
  /** Đang giữ phím Space trên ảnh đã phóng to -> kéo chuột trái để di chuyển ảnh thay vì đặt điểm. */
  spaceHeld = false;
  private pan: { x: number; y: number; panX: number; panY: number } | null = null;
  private drag: { key: ZoneName; index: number; moved: boolean } | null = null;
  private suppressClick = false;  // bấm / kéo đỉnh xong trình duyệt vẫn phát "click" lên khung vẽ -> bỏ qua
  private resizeObserver?: ResizeObserver;
  private flashTimer?: ReturnType<typeof setTimeout>;

  @ViewChild('stage') set stageRef(ref: ElementRef<HTMLElement> | undefined) {
    this.resizeObserver?.disconnect();
    if (!ref) return;
    this.resizeObserver = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      // Khung vẽ đổi cỡ (thu nhỏ cửa sổ...) -> giữ nguyên phần ảnh đang xem
      if (this.w && this.h) {
        this.panX *= width / this.w;
        this.panY *= height / this.h;
      }
      this.w = width;
      this.h = height;
      this.setPan(this.panX, this.panY);
      this.cdr.markForCheck();
    });
    this.resizeObserver.observe(ref.nativeElement);
  }

  ngOnInit(): void {
    const id = this.locationId ?? Number(this.route.snapshot.paramMap.get('id'));
    this.locationService.get(id).subscribe({
      next: (loc) => {
        this.location = loc;
        // Luôn bắt đầu TRỐNG: mỗi video vẽ vùng trên chính khung hình của nó (không nạp vùng đã lưu,
        // tránh vô tình dùng lại vùng của video / góc camera khác). Lưu sẽ thay vùng cũ của địa điểm.
        this.select('bottom');
        // Ảnh nền: video đang chọn > video mẫu > video đã tải lên của địa điểm
        if (this.sourceFile) this.loadFromFile(this.sourceFile);
        else if (this.useSample) this.loadSampleFrame();
        else if (loc.video_count > 0) this.loadServerFrame();
        this.cdr.markForCheck();
      },
      error: (err) => this.fail(apiErrorMessage(err, 'Không tải được địa điểm')),
    });
  }

  ngOnDestroy(): void {
    this.resizeObserver?.disconnect();
    clearTimeout(this.flashTimer);
    if (this.imageUrl) URL.revokeObjectURL(this.imageUrl);
  }

  // ───────────── ảnh nền ─────────────
  /** Lượt tải ảnh nền hiện tại: kết quả của lượt cũ về muộn (người dùng đã đổi nguồn) bị bỏ, không ghi đè ảnh mới. */
  private loadSeq = 0;

  private startLoad(): number {
    this.loadingFrame = true;
    this.errorMessage = '';
    return ++this.loadSeq;
  }

  /** Nhận ảnh nền (Blob) nếu vẫn là lượt tải mới nhất. */
  private finishLoad(seq: number, blob: Blob | null, source: string, errorText = ''): void {
    if (seq !== this.loadSeq) return;
    this.loadingFrame = false;
    if (blob) {
      this.imageSource = source;
      this.setImage(URL.createObjectURL(blob));
    } else {
      this.fail(errorText);
    }
  }

  loadServerFrame(): void {
    if (!this.location) return;
    const seq = this.startLoad();
    this.locationService.sampleFrame(this.location.id).subscribe({
      next: (blob) => this.finishLoad(seq, blob, 'video đã tải lên gần nhất của địa điểm'),
      error: (err) => this.finishLoad(seq, null, '', err?.status === 404
        ? 'Địa điểm chưa có video nào trên máy chủ, hãy chọn ảnh hoặc video từ máy'
        : 'Không lấy được khung hình từ video đã tải lên'),
    });
  }

  loadSampleFrame(): void {
    const seq = this.startLoad();
    this.analyzeService.getSampleFrame().subscribe({
      next: (blob) => this.finishLoad(seq, blob, 'video mẫu'),
      error: () => this.finishLoad(seq, null, '', 'Không lấy được khung hình từ video mẫu'),
    });
  }

  onFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) this.loadFromFile(file);
  }

  /**
   * Ảnh: dùng luôn. Video: chụp khung hình ở giây thứ 1 ngay trong trình duyệt (<video> + canvas).
   * Trình duyệt không đọc được (H.265 10-bit / HDR của iPhone, .avi, .mkv...) hoặc quá 8 s -> nhờ máy chủ đọc
   * từ CHÍNH file này. Không lùi về khung của video cũ trên máy chủ: dễ vẽ vùng nhầm lên khung hình khác.
   */
  loadFromFile(file: File): void {
    const seq = this.startLoad();
    if (file.type.startsWith('image/')) {
      this.finishLoad(seq, file, file.name);
      return;
    }
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    let done = false;
    // Dừng <video> tải tiếp (preload) rồi mới huỷ URL tạm, tránh lỗi ERR_FILE_NOT_FOUND trong console
    const release = () => {
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    };
    const giveUp = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      release();
      this.frameFromServer(seq, file);
    };
    const timer = setTimeout(giveUp, 8000);
    video.muted = true;
    video.preload = 'auto';
    video.onloadeddata = () => (video.currentTime = Math.min(1, (video.duration || 2) / 2));
    video.onseeked = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext('2d')?.drawImage(video, 0, 0);
      release();
      canvas.toBlob((blob) => (blob ? this.finishLoad(seq, blob, file.name) : this.frameFromServer(seq, file)),
        'image/jpeg', 0.9);
    };
    video.onerror = giveUp;
    video.src = url;
  }

  private frameFromServer(seq: number, file: File): void {
    if (seq !== this.loadSeq) return;
    this.analyzeService.frameFromFile(file).subscribe({
      next: (blob) => this.finishLoad(seq, blob, file.name),
      error: () => this.finishLoad(seq, null, '',
        `Không đọc được khung hình từ "${file.name}". Hãy chọn ảnh chụp màn hình của camera bằng nút "Ảnh hoặc video từ máy".`),
    });
  }

  private setImage(url: string): void {
    if (this.imageUrl) URL.revokeObjectURL(this.imageUrl);
    this.imageUrl = url;
    this.scanId++;
    this.resetZoom();
    this.cdr.markForCheck();
  }

  // ───────────── phóng to / di chuyển ảnh ─────────────
  get zoomPercent(): number {
    return Math.round(this.zoom * 100);
  }

  /** Phóng to quanh điểm (sx, sy) trên khung vẽ (px): điểm ảnh nằm dưới điểm đó đứng yên. */
  private zoomAt(target: number, sx: number, sy: number): void {
    let z = Math.min(MAX_ZOOM, Math.max(1, target));
    if (z < 1.02) z = 1;
    if (z === this.zoom) return;
    const ix = (sx - this.panX) / this.zoom;
    const iy = (sy - this.panY) / this.zoom;
    this.zoom = z;
    this.setPan(sx - ix * z, sy - iy * z);
  }

  /** Nút / phím +, -: phóng quanh con trỏ nếu chuột đang ở trên ảnh, không thì quanh tâm khung. */
  zoomBy(factor: number): void {
    const c = this.cursor;
    this.zoomAt(this.zoom * factor, c ? this.sx(c.x) : this.w / 2, c ? this.sy(c.y) : this.h / 2);
  }

  resetZoom(): void {
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.pan = null;
    this.spaceHeld = false;
  }

  /** Ảnh luôn phủ kín khung vẽ: không kéo được ra ngoài mép. */
  private setPan(x: number, y: number): void {
    this.panX = Math.min(0, Math.max(this.w - this.w * this.zoom, x));
    this.panY = Math.min(0, Math.max(this.h - this.h * this.zoom, y));
  }

  /** Lăn chuột trên ảnh = phóng to / thu nhỏ quanh con trỏ (kể cả chụm 2 ngón trên touchpad). */
  onWheel(e: WheelEvent): void {
    e.preventDefault();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? rect.height : 1;   // dòng / trang -> px
    this.zoomAt(this.zoom * Math.exp(-e.deltaY * unit * 0.002), e.clientX - rect.left, e.clientY - rect.top);
  }

  /**
   * Nhấn chuột xuống khung vẽ (nhấn lên đỉnh bằng chuột trái thì onVertexDown chặn lan truyền, không tới đây).
   * 1. Xoá cờ chặn click còn sót: kéo đỉnh rồi thả chuột NGOÀI khung vẽ thì click không về khung vẽ để tự xoá cờ,
   *    lần bấm đặt điểm kế tiếp sẽ bị nuốt mất.
   * 2. Kéo bằng chuột giữa / chuột phải, hoặc giữ Space + chuột trái -> di chuyển ảnh đang phóng to.
   */
  onStagePointerDown(e: PointerEvent): void {
    this.suppressClick = false;
    const wantPan = e.button === 1 || e.button === 2 || (e.button === 0 && this.spaceHeld);
    if (!wantPan || this.zoom <= 1) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    this.pan = { x: e.clientX, y: e.clientY, panX: this.panX, panY: this.panY };
    if (e.button === 0) this.suppressClick = true;   // thả chuột trái sau khi kéo không đặt điểm
  }

  /** Chặn biểu tượng cuộn tự động của Windows khi bấm chuột giữa. */
  onStageMouseDown(e: MouseEvent): void {
    if (e.button === 1) e.preventDefault();
  }

  // ───────────── chọn vùng / phím tắt ─────────────
  select(key: ZoneName): void {
    this.active = key;
    this.drawing = false;
  }

  @HostListener('document:keydown', ['$event'])
  onKey(e: KeyboardEvent): void {
    const target = e.target as HTMLElement;
    if (target.closest('input, textarea, select')) return;
    if (e.key === 'Escape' && this.embedded) {
      this.closed.emit();
      return;
    }
    const idx = ['1', '2', '3', '4'].indexOf(e.key);
    if (idx >= 0) {
      this.select(ZONE_DEFS[idx].key);
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      this.undoPoint();
    } else if (e.key === 'Enter') {
      this.nextZone();
    } else if (e.key.toLowerCase() === 'g') {
      this.showGrid = !this.showGrid;
    } else if (e.key === '+' || e.key === '=') {
      this.zoomBy(ZOOM_STEP);
    } else if (e.key === '-') {
      this.zoomBy(1 / ZOOM_STEP);
    } else if (e.key === '0') {
      this.resetZoom();
    } else if (e.key === ' ' && this.zoom > 1 && this.cursor) {
      // Chỉ khi chuột đang ở trên ảnh: Space ở chỗ khác vẫn cuộn trang / bấm nút như bình thường
      this.spaceHeld = true;
    } else {
      return;
    }
    e.preventDefault();
    this.cdr.markForCheck();
  }

  @HostListener('document:keyup', ['$event'])
  onKeyUp(e: KeyboardEvent): void {
    if (e.key !== ' ' || !this.spaceHeld) return;
    e.preventDefault();             // không để Space "bấm" nút đang được focus
    this.spaceHeld = false;
    this.cdr.markForCheck();
  }

  /** Chuyển cửa sổ khi đang giữ Space: không nhận được keyup -> bỏ trạng thái giữ. */
  @HostListener('window:blur')
  onWindowBlur(): void {
    this.spaceHeld = false;
    this.pan = null;
  }

  /** Sang vùng chưa vẽ xong tiếp theo. */
  nextZone(): void {
    const start = ZONE_DEFS.findIndex((d) => d.key === this.active);
    for (let i = 1; i <= ZONE_DEFS.length; i++) {
      const def = ZONE_DEFS[(start + i) % ZONE_DEFS.length];
      if (this.zones[def.key].length < 3) {
        this.select(def.key);
        return;
      }
    }
  }

  // ───────────── vẽ bằng chuột ─────────────
  /** Vị trí chuột -> tọa độ tỉ lệ 0..1 trên ẢNH (đã tính mức phóng to và độ dời). */
  private toNorm(e: PointerEvent | MouseEvent): Pt {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const clamp = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 10000) / 10000;
    return {
      x: clamp((e.clientX - rect.left - this.panX) / (rect.width * this.zoom)),
      y: clamp((e.clientY - rect.top - this.panY) / (rect.height * this.zoom)),
    };
  }

  onPointerMove(e: PointerEvent): void {
    if (this.pan) {
      this.setPan(this.pan.panX + e.clientX - this.pan.x, this.pan.panY + e.clientY - this.pan.y);
      return;
    }
    this.cursor = this.toNorm(e);
    if (this.drag) {
      const pts = [...this.zones[this.drag.key]];
      pts[this.drag.index] = [this.cursor.x, this.cursor.y];
      this.zones[this.drag.key] = pts;
      this.drag.moved = true;
    }
  }

  onPointerLeave(): void {
    if (!this.drag && !this.pan) this.cursor = null;
  }

  /** Chỉ đỉnh của vùng ĐANG CHỌN nhận chuột (template); vùng khác muốn sửa thì chọn vùng đó trước.
   *  Tránh lỗi đặt điểm sát đỉnh của vùng bên cạnh thì bị "cướp" sang kéo vùng kia. */
  onVertexDown(e: PointerEvent, index: number): void {
    // Chuột giữa / phải / Space + chuột trái: để khung vẽ nhận (di chuyển ảnh), không kéo đỉnh
    if (e.button !== 0 || this.spaceHeld) return;
    e.stopPropagation();
    this.suppressClick = true;
    // Bấm điểm đầu của vùng đang vẽ (đủ 3 điểm, chưa khép) = khép vùng
    if (this.drawing && index === 0 && this.zones[this.active].length >= 3 && e.detail < 2) {
      this.closeZone();
      return;
    }
    this.drag = { key: this.active, index, moved: false };
  }

  /** Nhả chuột ở bất kỳ đâu (kể cả ngoài khung vẽ) -> kết thúc kéo đỉnh. */
  @HostListener('document:pointerup')
  onPointerUp(): void {
    this.drag = null;
    this.pan = null;
  }

  get panning(): boolean {
    return this.pan !== null;
  }

  onVertexDblClick(e: MouseEvent, index: number): void {
    e.stopPropagation();
    this.zones[this.active] = this.zones[this.active].filter((_, i) => i !== index);
  }

  /** Xoá hẳn một vùng (nút thùng rác trên thẻ vùng). */
  removeZone(e: Event, key: ZoneName): void {
    e.stopPropagation();
    this.zones[key] = [];
    this.select(key);
    this.successMessage = '';
  }

  clearAll(): void {
    if (!ZONE_DEFS.some((d) => this.zones[d.key].length)) return;
    if (!confirm('Xóa tất cả các vùng đang vẽ?')) return;
    for (const d of ZONE_DEFS) this.zones[d.key] = [];
    this.select('bottom');
  }

  get hasAnyPoint(): boolean {
    return ZONE_DEFS.some((d) => this.zones[d.key].length > 0);
  }

  onStageClick(e: MouseEvent): void {
    if (this.suppressClick) {
      this.suppressClick = false;
      return;
    }
    if (e.button !== 0 || this.zoneLocked || this.spaceHeld) return;
    const p = this.toNorm(e);
    if (this.nearFirst) {
      this.closeZone();
      return;
    }
    this.zones[this.active] = [...this.zones[this.active], [p.x, p.y]];
    this.drawing = true;
    this.successMessage = '';
  }

  /** Vùng đang chọn đã khép (đủ điểm, không ở chế độ vẽ): bấm chỗ trống không thêm điểm. */
  get zoneLocked(): boolean {
    return !this.drawing && this.zones[this.active].length >= 3;
  }

  /** Con trỏ đang ở gần điểm đầu của vùng đang vẽ (đủ 3 điểm) -> bấm sẽ khép vùng. */
  get nearFirst(): boolean {
    const pts = this.zones[this.active];
    if (!this.cursor || !this.drawing || pts.length < 3) return false;
    const dx = (pts[0][0] - this.cursor.x) * this.w * this.zoom;
    const dy = (pts[0][1] - this.cursor.y) * this.h * this.zoom;
    return Math.hypot(dx, dy) <= CLOSE_RADIUS_PX;
  }

  private closeZone(): void {
    const key = this.active;
    this.drawing = false;
    this.flashKey = key;
    clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => {
      this.flashKey = null;
      this.cdr.markForCheck();
    }, 900);
    this.nextZone();
  }

  undoPoint(): void {
    this.zones[this.active] = this.zones[this.active].slice(0, -1);
    this.drawing = this.zones[this.active].length > 0;
  }

  clearZone(): void {
    this.zones[this.active] = [];
    this.drawing = false;
  }

  // ───────────── dữ liệu cho template (pixel màn hình, đã tính phóng to) ─────────────
  /** Tọa độ tỉ lệ trên ảnh -> px trên khung vẽ. */
  sx(x: number): number {
    return x * this.w * this.zoom + this.panX;
  }

  sy(y: number): number {
    return y * this.h * this.zoom + this.panY;
  }

  px(p: ZonePoint): Pt {
    return { x: this.sx(p[0]), y: this.sy(p[1]) };
  }

  /** Điểm (px màn hình) nằm trong khung vẽ, cho phép lố ra ngoài mép `margin` px. */
  onStage(p: Pt, margin = 0): boolean {
    return p.x >= -margin && p.x <= this.w + margin && p.y >= -margin && p.y <= this.h + margin;
  }

  path(key: ZoneName): string {
    return this.zones[key].map((p) => `${this.sx(p[0])},${this.sy(p[1])}`).join(' ');
  }

  /** Đường "dây thun" từ điểm cuối tới con trỏ. */
  get rubber(): { x1: number; y1: number; x2: number; y2: number } | null {
    const pts = this.zones[this.active];
    if (!this.cursor || !pts.length || this.drag || this.zoneLocked || this.spaceHeld) return null;
    const last = this.px(pts[pts.length - 1]);
    return { x1: last.x, y1: last.y, x2: this.sx(this.cursor.x), y2: this.sy(this.cursor.y) };
  }

  /** Đường khép tạm từ con trỏ về điểm đầu. */
  get closing(): { x1: number; y1: number; x2: number; y2: number } | null {
    const pts = this.zones[this.active];
    if (!this.cursor || pts.length < 2 || this.drag || this.zoneLocked || this.spaceHeld) return null;
    const first = this.px(pts[0]);
    return { x1: this.sx(this.cursor.x), y1: this.sy(this.cursor.y), x2: first.x, y2: first.y };
  }

  /** Tâm vùng (px màn hình) để đặt nhãn. */
  centroid(key: ZoneName): Pt {
    const pts = this.zones[key];
    return this.px([
      pts.reduce((s, p) => s + p[0], 0) / pts.length,
      pts.reduce((s, p) => s + p[1], 0) / pts.length,
    ]);
  }

  /** Diện tích vùng, % khung hình (công thức shoelace trên tọa độ tỉ lệ). */
  area(key: ZoneName): number {
    const pts = this.zones[key];
    if (pts.length < 3) return 0;
    let s = 0;
    for (let i = 0; i < pts.length; i++) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[(i + 1) % pts.length];
      s += x1 * y2 - x2 * y1;
    }
    return Math.abs(s) * 50;
  }

  def(key: ZoneName): ZoneDef {
    return ZONE_DEFS.find((d) => d.key === key)!;
  }

  // ───────────── kiểm tra ─────────────
  /** Các cặp vùng chồng lên nhau không được phép (Đi thẳng chồng vùng rẽ thì được: vùng rẽ được ưu tiên). */
  get overlaps(): [ZoneDef, ZoneDef][] {
    const done = ZONE_DEFS.filter((d) => this.zones[d.key].length >= 3);
    const out: [ZoneDef, ZoneDef][] = [];
    for (let i = 0; i < done.length; i++) {
      for (let j = i + 1; j < done.length; j++) {
        if (MAY_OVERLAP.has(`${done[i].key}-${done[j].key}`)) continue;
        if (polygonsOverlap(this.zones[done[i].key], this.zones[done[j].key])) out.push([done[i], done[j]]);
      }
    }
    return out;
  }

  /** Vùng rẽ cách xa vùng Đi thẳng (có khe hở) — chỉ cảnh báo, không chặn lưu. */
  get detachedTurns(): ZoneDef[] {
    const straight = this.zones.straight;
    if (straight.length < 3) return [];
    return ZONE_DEFS.filter((d) => (d.key === 'left' || d.key === 'right') && this.zones[d.key].length >= 3
      && polygonGap(this.zones[d.key], straight) > MAX_TURN_GAP);
  }

  get detachedLabels(): string {
    return this.detachedTurns.map((z) => z.label).join(', ');
  }

  get incompleteZone(): ZoneDef | undefined {
    return ZONE_DEFS.find((d) => this.zones[d.key].length > 0 && this.zones[d.key].length < 3);
  }

  get hasExit(): boolean {
    return ZONE_DEFS.some((d) => d.key !== 'bottom' && this.zones[d.key].length >= 3);
  }

  get ready(): boolean {
    return this.zones.bottom.length >= 3 && this.hasExit && !this.incompleteZone && !this.overlaps.length;
  }

  // ───────────── lưu ─────────────
  save(): void {
    if (!this.location || this.saving) return;
    const incomplete = this.incompleteZone;
    if (incomplete) return this.fail(`Vùng "${incomplete.label}" mới có ${this.zones[incomplete.key].length} điểm, cần ít nhất 3 điểm hoặc xóa vùng đó`);
    if (this.zones.bottom.length < 3) return this.fail('Cần vẽ vùng làn chờ');
    if (!this.hasExit) return this.fail('Cần vẽ ít nhất một vùng ra: rẽ trái, đi thẳng hoặc rẽ phải');
    const overlap = this.overlaps[0];
    if (overlap) return this.fail(`Vùng "${overlap[0].label}" đang chồng lên vùng "${overlap[1].label}"`);

    const payload: LocationZones = {};
    for (const def of ZONE_DEFS) if (this.zones[def.key].length >= 3) payload[def.key] = this.zones[def.key];
    this.saving = true;
    this.errorMessage = '';
    this.locationService.saveZones(this.location.id, payload).subscribe({
      next: (loc) => {
        this.location = loc;
        this.saving = false;
        if (this.embedded) {
          this.saved.emit(loc);
          return;
        }
        // Trang Phân tích video luôn bắt vẽ lại vùng trên khung hình của từng video (video-analysis.ts needsZones)
        this.successMessage = 'Đã lưu vùng của địa điểm. Khi phân tích, trang Phân tích video vẫn yêu cầu vẽ vùng '
          + 'trên khung hình của chính video được chọn';
        this.cdr.markForCheck();
      },
      error: (err) => {
        this.saving = false;
        this.fail(apiErrorMessage(err, 'Không lưu được vùng'));
      },
    });
  }

  private fail(message: string): void {
    this.errorMessage = message;
    this.successMessage = '';
    this.cdr.markForCheck();
  }
}

// ───────────── hình học ─────────────
function segmentsCross(a: ZonePoint, b: ZonePoint, c: ZonePoint, d: ZonePoint): boolean {
  const orient = (p: ZonePoint, q: ZonePoint, r: ZonePoint) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const o1 = orient(a, b, c), o2 = orient(a, b, d), o3 = orient(c, d, a), o4 = orient(c, d, b);
  return o1 * o2 < 0 && o3 * o4 < 0;
}

function pointInPolygon(p: ZonePoint, poly: ZonePoint[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function pointSegmentDistance(p: ZonePoint, a: ZonePoint, b: ZonePoint): number {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** Khoảng cách ngắn nhất giữa 2 đa giác (tọa độ tỉ lệ); 0 nếu chồng nhau. */
function polygonGap(a: ZonePoint[], b: ZonePoint[]): number {
  if (polygonsOverlap(a, b)) return 0;
  let best = Infinity;
  for (const [p, poly] of [[a, b], [b, a]] as const) {
    for (const v of p) {
      for (let i = 0; i < poly.length; i++) best = Math.min(best, pointSegmentDistance(v, poly[i], poly[(i + 1) % poly.length]));
    }
  }
  return best;
}

/** Hai đa giác chồng nhau: cạnh cắt nhau, hoặc một đỉnh nằm trong đa giác kia. */
function polygonsOverlap(a: ZonePoint[], b: ZonePoint[]): boolean {
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < b.length; j++) {
      if (segmentsCross(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length])) return true;
    }
  }
  return pointInPolygon(a[0], b) || pointInPolygon(b[0], a);
}
