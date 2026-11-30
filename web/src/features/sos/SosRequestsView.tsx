import React, { useState, useEffect, useCallback } from 'react';
import {
  Search,
  Loader2,
  Phone,
  MapPin,
  Camera,
  Users,
  Clock,
  CheckCircle2,
  LifeBuoy,
  Compass,
  AlertTriangle,
  PhoneCall,
  X,
  Truck,
  Shield,
  Package,
  ChevronLeft,
  ChevronRight,
  ShieldCheck,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { User } from '@/types/auth';
import type { SosRequestItem, AdministrativeAreaItem, VehicleItem } from '@/types';
import {
  fetchSosRequests,
  createSosRequest,
  completeSosRequest,
  fetchAdministrativeAreas,
  fetchVehicles,
  deleteSosRequestApi,
  clearCancelledSosApi,
  reanalyzeSosAiApi,
} from '@/api';
import {
  ExcelExportButton,
  TableBulkActionBar,
  TableRowCheckbox,
  TableSelectAllCheckbox,
  runBulkOperation,
  useTableSelection,
} from '@/components/common/TableBulkKit';
import { exportTableToExcel } from '@/utils/tableExcelExport';
import { onSosCreated, onSosUpdated, onSosDeleted, getSocket } from '@/services/socketService';
import { EMERGENCY_TYPE_LABELS, formatPriorityGroupLabel } from '@/features/hazards';
import { toast } from '@/components/common/toast';
import { SearchableSelect } from '@/components/common/SearchableSelect';
import { DaNangAreaSelect } from '@/components/common/DaNangAreaSelect';
import { getShoreHandoffVehicleStatusMeta } from '@/utils/shoreHandoffStatus';
import { useAdministrativeFilter } from '@/hooks/useAdministrativeFilter';
import { DetailSheet } from '@/components/common/DetailSheet';
import { SyncLogoLoader } from '@/components/common/SyncLogoLoader';
import './SosRequestsView.css';

export interface SosRequestsViewProps {
  onOpenMap: (sosId?: any) => void;
  user?: User;
}

// Helper lấy 2 chữ cái đầu làm Avatar đại diện
const getInitials = (name?: string | null) => {
  if (!name) return 'ND';
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
};

// Component Avatar an toàn: Tự động gắn referrerPolicy="no-referrer" và tự fallback về Initials nếu link ảnh hỏng/403
const SafeAvatar: React.FC<{
  src?: string | null;
  name: string;
  style?: React.CSSProperties;
}> = ({ src, name, style }) => {
  const [hasError, setHasError] = useState(false);
  const initials = getInitials(name);

  useEffect(() => {
    setHasError(false);
  }, [src]);

  if (!src || hasError) {
    return <span style={{ fontWeight: 800 }}>{initials}</span>;
  }

  return (
    <img
      src={src}
      alt={name}
      referrerPolicy="no-referrer"
      onError={() => setHasError(true)}
      style={{
        width: '100%',
        height: '100%',
        objectFit: 'cover',
        borderRadius: 'inherit',
        display: 'block',
        ...style,
      }}
    />
  );
};

// Module-level in-memory cache để chuyển tab tức thì 0ms, không bị nhấp nháy/giật lag dữ liệu
let memoryCachedSosList: SosRequestItem[] | null = null;
let memoryCachedAreas: AdministrativeAreaItem[] | null = null;
let memoryCachedVehicles: VehicleItem[] | null = null;

// Khôi phục từ sessionStorage để ngay cả khi vừa mở lại trang / F5 vẫn nạp dữ liệu tức thì 0ms
try {
  const savedSos = sessionStorage.getItem('sos_requests_cache');
  if (savedSos) {
    memoryCachedSosList = JSON.parse(savedSos);
  }
  const savedAreas = sessionStorage.getItem('sos_areas_cache');
  if (savedAreas) {
    memoryCachedAreas = JSON.parse(savedAreas);
  }
} catch { }

export const SosRequestsView: React.FC<SosRequestsViewProps> = ({ onOpenMap, user }) => {
  const [loading, setLoading] = useState(() => !memoryCachedSosList || memoryCachedSosList.length === 0);
  const [sosList, setSosList] = useState<SosRequestItem[]>(() => memoryCachedSosList || []);
  const [areas, setAreas] = useState<AdministrativeAreaItem[]>(() => memoryCachedAreas || []);
  const [, setVehicles] = useState<VehicleItem[]>(() => memoryCachedVehicles || []);

  const [triageFilter, setTriageFilter] = useState<'ALL' | 'ACTIVE_ALL' | 'CRITICAL' | 'HIGH' | 'PENDING' | 'RESCUING' | 'COMPLETED' | 'CANCELLED'>('ALL');
  const [progressFilter, setProgressFilter] = useState<'ALL' | 'PENDING' | 'ASSIGNED' | 'ON_THE_WAY' | 'RESCUING' | 'COMPLETED' | 'CANCELLED'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const isAdmin = Boolean(user?.roles?.includes('ADMIN') || (user as any)?.role === 'ADMIN');
  const {
    wards: adminFilterWards,
    wardsLoading: adminFilterWardsLoading,
    selectedAreaId: adminAreaFilter,
    setSelectedAreaId: setAdminAreaFilter,
  } = useAdministrativeFilter({
    isAdmin: true,
    wardsScopeProvince: 'Đà Nẵng',
  });
  const [previewPhotos, setPreviewPhotos] = useState<{
    images: string[];
    activeIndex: number;
    title?: string;
  } | null>(null);
  const [selectedSosDetail, setSelectedSosDetail] = useState<SosRequestItem | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  // State phục vụ modal nhận SOS hotline thủ công (UC-L02)
  const [showHotlineModal, setShowHotlineModal] = useState(false);

  // State phục vụ Modal Popup xác nhận chuẩn hiện đại thay cho window.confirm / alert cũ
  const [confirmDialog, setConfirmDialog] = useState<{
    isOpen: boolean;
    title: string;
    description: string;
    highlightText?: string;
    confirmText?: string;
    cancelText?: string;
    variant?: 'danger' | 'warning' | 'primary';
    isSubmitting?: boolean;
    onConfirm: () => Promise<void> | void;
  } | null>(null);
  const [hotlineForm, setHotlineForm] = useState({
    name: '',
    phone: '',
    people: '1',
    emergencyType: 'FLOOD',
    priority: 'CRITICAL',
    address: '',
    description: '',
    areaId: '',
  });

  const loadData = useCallback(async () => {
    try {
      if (!memoryCachedSosList || memoryCachedSosList.length === 0) {
        setLoading(true);
      }
      const isLocalAuthOnly =
        (Boolean(user?.authority) ||
          Boolean(user?.roles?.includes('LOCAL_AUTHORITY')) ||
          Boolean(user?.roles?.includes('AUTHORITY'))) &&
        !user?.roles?.includes('ADMIN');
      const sosQueryParams: Record<string, string> = { limit: '100' };
      if (isLocalAuthOnly && user?.authority?.areaId) {
        sosQueryParams.areaId = String(user.authority.areaId);
      }

      // 1. Ưu tiên nạp danh sách SOS ngay lập tức, render bảng tức thì không đợi areas/vehicles
      const sosPromise = fetchSosRequests(sosQueryParams)
        .then((res) => {
          if (res.success && Array.isArray(res.data)) {
            memoryCachedSosList = res.data;
            try {
              sessionStorage.setItem('sos_requests_cache', JSON.stringify(res.data));
            } catch { }
            setSosList(res.data);
          }
          return res;
        })
        .catch((err) => {
          console.error('Lỗi khi tải dữ liệu SOS:', err);
        })
        .finally(() => {
          setLoading(false);
        });

      // 2. Tải khu vực hành chính (chạy ngầm, không block giao diện)
      const areaPromise = fetchAdministrativeAreas()
        .then((res) => {
          if (res.success && res.data) {
            memoryCachedAreas = res.data;
            try {
              sessionStorage.setItem('sos_areas_cache', JSON.stringify(res.data));
            } catch { }
            setAreas(res.data);
            const defaultAreaId = user?.authority?.areaId || (res.data[0]?._id ?? '');
            if (res.data.length > 0) {
              setHotlineForm((f) => ({ ...f, areaId: f.areaId || defaultAreaId }));
            }
          }
        })
        .catch(() => { });

      // 3. Tải phương tiện (chạy ngầm)
      const vehPromise = fetchVehicles()
        .then((res) => {
          if (res.success && res.data) {
            memoryCachedVehicles = res.data;
            setVehicles(res.data);
          } else {
            setVehicles([]);
          }
        })
        .catch(() => {
          setVehicles([]);
        });

      await Promise.allSettled([sosPromise, areaPromise, vehPromise]);
    } catch (err) {
      console.error('Lỗi khi tải dữ liệu SOS:', err);
    } finally {
      setLoading(false);
    }
  }, [user?.authority?.areaId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Realtime subscription cho SOS Requests qua Socket.IO (không cần F5)
  useEffect(() => {
    const unsubCreated = onSosCreated((newSos) => {
      console.log('⚡ [SosRequestsView] Nhận yêu cầu SOS mới realtime:', newSos);
      loadData();
    });

    const unsubUpdated = onSosUpdated((updatedSos) => {
      console.log('⚡ [SosRequestsView] Cập nhật trạng thái SOS realtime:', updatedSos);
      loadData();
    });


    const s = getSocket();
    const handleHandoff = () => {
      console.log('⚡ [SosRequestsView] Nhận sự kiện tiếp vận bờ Realtime');
      loadData();
    };
    s.on('sos:shore_handoff_requested', handleHandoff);
    s.on('sos:shore_handoff_assigned', handleHandoff);
    s.on('assignment:updated', handleHandoff);
    s.on('assignment:completed', handleHandoff);


    const unsubDeleted = onSosDeleted((deletedData) => {
      console.log('🗑️ [SosRequestsView] Xóa SOS realtime:', deletedData);
      loadData();
    });


    return () => {
      unsubCreated();
      unsubUpdated();

      s.off('sos:shore_handoff_requested', handleHandoff);
      s.off('sos:shore_handoff_assigned', handleHandoff);
      s.off('assignment:updated', handleHandoff);
      s.off('assignment:completed', handleHandoff);


      unsubDeleted();

    };
  }, [loadData]);

  useEffect(() => {
    if (!previewPhotos) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPreviewPhotos(null);
      } else if (e.key === 'ArrowLeft') {
        setPreviewPhotos((prev) =>
          prev && prev.images.length > 1
            ? { ...prev, activeIndex: (prev.activeIndex - 1 + prev.images.length) % prev.images.length }
            : prev
        );
      } else if (e.key === 'ArrowRight') {
        setPreviewPhotos((prev) =>
          prev && prev.images.length > 1
            ? { ...prev, activeIndex: (prev.activeIndex + 1) % prev.images.length }
            : prev
        );
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [Boolean(previewPhotos)]);

  // Hành động xóa 1 ca SOS đã đóng / đã hủy (Mở Modal Popup phong cách Mobile App)
  const handleDeleteSingleSos = (sosId: string, sosCode?: string) => {
    setConfirmDialog({
      isOpen: true,
      title: 'Xóa ca cứu hộ',
      description: `Bạn có chắc chắn muốn xóa ca cứu hộ ${sosCode ? `#${sosCode}` : 'này'}?`,
      confirmText: 'Xóa',
      cancelText: 'Hủy',
      variant: 'danger',
      onConfirm: async () => {
        try {
          setConfirmDialog((prev) => (prev ? { ...prev, isSubmitting: true } : null));
          setLoading(true);

          // Cập nhật bộ nhớ đệm và giao diện ngay lập tức 0ms
          memoryCachedSosList = (memoryCachedSosList || []).filter((s) => s._id !== sosId);
          try {
            sessionStorage.setItem('sos_requests_cache', JSON.stringify(memoryCachedSosList));
          } catch { }
          setSosList((prev) => prev.filter((s) => s._id !== sosId));

          await deleteSosRequestApi(sosId);
          toast.success(`Đã xóa ca ${sosCode || 'cứu hộ'} thành công!`, 'Đã xóa');
          setConfirmDialog(null);
          await loadData();
        } catch (err: any) {
          toast.error(err?.message || 'Không thể xóa ca cứu hộ', 'Lỗi');
          setConfirmDialog(null);
          loadData();
        } finally {
          setLoading(false);
        }
      },
    });
  };

  // Hành động dọn sạch tất cả các ca đã hủy (Clear Trash) - (Mở Modal Popup phong cách Mobile App)
  const handleClearAllCancelled = () => {
    const cancelledItems = sosList.filter((s) => s.status === 'CANCELLED' || s.status === 'REJECTED');
    const currentCancelled = cancelledItems.length;
    if (currentCancelled === 0) return;

    setConfirmDialog({
      isOpen: true,
      title: 'Dọn sạch ca đã hủy',
      description: `Bạn có chắc chắn muốn xóa toàn bộ ${currentCancelled} ca đã hủy khỏi hệ thống?`,
      confirmText: 'Xóa',
      cancelText: 'Hủy',
      variant: 'danger',
      onConfirm: async () => {
        try {
          setConfirmDialog((prev) => (prev ? { ...prev, isSubmitting: true } : null));
          setLoading(true);
          const ids = cancelledItems.map((s) => s._id);

          // Cập nhật ngay bộ nhớ đệm và giao diện tức thì 0ms
          memoryCachedSosList = (memoryCachedSosList || []).filter(
            (s) => !ids.includes(s._id) && s.status !== 'CANCELLED' && s.status !== 'REJECTED'
          );
          try {
            sessionStorage.setItem('sos_requests_cache', JSON.stringify(memoryCachedSosList));
          } catch { }
          setSosList(memoryCachedSosList);

          const res = await clearCancelledSosApi(ids);
          toast.success(res?.message || `Đã dọn dẹp sạch ${res?.data?.deletedCount ?? currentCancelled} ca đã hủy!`, 'Dọn dẹp thành công');
          setConfirmDialog(null);
          await loadData();
        } catch (err: any) {
          toast.error(err?.message || 'Không thể dọn dẹp các ca đã hủy', 'Lỗi');
          setConfirmDialog(null);
          loadData();
        } finally {
          setLoading(false);
        }
      },
    });
  };

  // Hành động 3: Tiếp nhận SOS qua Hotline
  const handleHotlineSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hotlineForm.areaId && areas.length > 0) {
      hotlineForm.areaId = areas[0]._id;
    }
    try {
      setLoading(true);
      await createSosRequest({
        areaId: hotlineForm.areaId || (areas[0]?._id as string),
        address: hotlineForm.address,
        location: {
          type: 'Point',
          coordinates: [108.254, 15.972], // Tọa độ mặc định trung tâm Ngũ Hành Sơn
        },
        emergencyType: hotlineForm.emergencyType,
        priority: hotlineForm.priority,
        people: parseInt(hotlineForm.people, 10) || 1,
        description: `[Tiếp nhận Hotline] Người gọi: ${hotlineForm.name} (${hotlineForm.phone}). ${hotlineForm.description}`,
      });
      toast.success(
        `Đã tạo thành công yêu cầu SOS từ cuộc gọi của: ${hotlineForm.name}!`,
        'Tiếp nhận Hotline thành công'
      );
      setShowHotlineModal(false);
      setHotlineForm({
        name: '',
        phone: '',
        people: '1',
        emergencyType: 'FLOOD',
        priority: 'CRITICAL',
        address: '',
        description: '',
        areaId: areas[0]?._id || '',
      });
      loadData();
    } catch (err: any) {
      toast.error(err?.message || 'Không thể tạo yêu cầu SOS qua hotline', 'Lỗi tiếp nhận');
    } finally {
      setLoading(false);
    }
  };


  // Helper xác định trạng thái thực tế nhất của ca SOS & Phân công
  const normalizeStatusRank = (status?: string): number => {
    if (!status) return 0;
    const s = String(status).toUpperCase();
    if (['COMPLETED', 'RESOLVED'].includes(s)) return 6;
    if (['RESCUING', 'IN_PROGRESS'].includes(s)) return 5;
    if (['ARRIVED', 'ON_SCENE'].includes(s)) return 4;
    if (['ON_THE_WAY', 'EN_ROUTE', 'DISPATCHED'].includes(s)) return 3;
    if (s === 'ACCEPTED') return 2;
    if (['ASSIGNED', 'PENDING_RESCUER'].includes(s)) return 1;
    if (['REJECTED', 'CANCELLED'].includes(s)) return -1;
    return 0;
  };

  const getEffectiveStatus = (sos?: SosRequestItem | null): string => {
    if (!sos) return 'PENDING';
    if (sos.status === 'CANCELLED') return 'CANCELLED';
    if (sos.status === 'REJECTED') return 'REJECTED';
    const hasPendingShoreHandoff = Boolean(
      sos.status !== 'COMPLETED' &&
      (sos.status as string) !== 'RESOLVED' &&
      sos.shoreHandoff &&
      ['REQUESTED', 'ASSIGNED'].includes(String(sos.shoreHandoff.status || '').toUpperCase()) &&
      !sos.shoreHandoff.completedAt
    );

    const sRank = normalizeStatusRank(sos.status);
    let aRank = normalizeStatusRank(sos.assignment?.status);
    if (hasPendingShoreHandoff && aRank === 6) {
      aRank = 5; // Đội cứu hộ đã xong nhưng vẫn đợi xe tiếp vận -> giữ trạng thái Đang cứu hộ
    }

    if (sRank === -1 && aRank === -1) return 'REJECTED';
    if (aRank === -1 && sRank <= 1) return 'REJECTED';

    const maxRank = Math.max(sRank, aRank);
    switch (maxRank) {
      case 6: return 'COMPLETED';
      case 5: return 'RESCUING';
      case 4: return 'ARRIVED';
      case 3: return 'ON_THE_WAY';
      case 2: return 'ACCEPTED';
      case 1: return 'ASSIGNED';
      default: return sos.status || 'PENDING';
    }
  };

  const getProgressCategory = (
    sos: SosRequestItem
  ): 'PENDING' | 'ASSIGNED' | 'ON_THE_WAY' | 'RESCUING' | 'COMPLETED' | 'CANCELLED' => {
    const effStatus = getEffectiveStatus(sos);
    if (effStatus === 'COMPLETED') return 'COMPLETED';
    if (['ARRIVED', 'RESCUING', 'IN_PROGRESS'].includes(effStatus)) return 'RESCUING';
    if (['ON_THE_WAY', 'EN_ROUTE', 'DISPATCHED'].includes(effStatus)) return 'ON_THE_WAY';
    if (effStatus === 'ACCEPTED' || effStatus === 'ASSIGNED') return 'ASSIGNED';
    if (effStatus === 'CANCELLED' || effStatus === 'REJECTED') return 'CANCELLED';
    return 'PENDING';
  };

  const getAssignedTeamName = (sos: SosRequestItem): string | null => {
    if (sos.assignment?.rescueTeamId && typeof sos.assignment.rescueTeamId === 'object') {
      return (sos.assignment.rescueTeamId as any).name || null;
    }
    if (sos.assignment?.rescueTeamName) {
      return sos.assignment.rescueTeamName;
    }
    return null;
  };

  const getAssignedLeader = (sos: SosRequestItem): { name: string; phone?: string } | null => {
    const rescuer = sos.assignment?.rescuerId;
    if (rescuer && typeof rescuer === 'object') {
      return {
        name: (rescuer as any).fullName || 'Cứu hộ viên',
        phone: (rescuer as any).phone || undefined,
      };
    }
    if (sos.assignment?.rescuerName) {
      return {
        name: sos.assignment.rescuerName,
        phone: undefined,
      };
    }
    return null;
  };

  const getAssignedVehicle = (sos: SosRequestItem): string | null => {
    const veh = sos.assignment?.vehicleId;
    if (veh && typeof veh === 'object') {
      const type = (veh as any).type || 'Phương tiện';
      const plate = (veh as any).plateNumber ? `(${(veh as any).plateNumber})` : '';
      return `${type} ${plate}`.trim();
    }
    if (sos.assignment?.vehicleName) {
      return sos.assignment.vehicleName;
    }
    return null;
  };

  const renderStepper = (effectiveStatus: string) => {
    if (effectiveStatus === 'CANCELLED' || effectiveStatus === 'REJECTED') {
      return (
        <div style={{ padding: '10px 14px', background: 'var(--dm-surface-subtle)', borderRadius: 8, border: '1px solid var(--dm-border-strong)', display: 'flex', alignItems: 'center', gap: 8, color: 'var(--dm-text-muted)', fontSize: 12.5, fontWeight: 600 }}>
          <XCircle size={16} color="#64748b" />
          <span>Yêu cầu cứu nạn đã được hủy (Người dân báo đã an toàn hoặc hủy bỏ)</span>
        </div>
      );
    }

    const stepRank = (() => {
      switch (effectiveStatus) {
        case 'COMPLETED': return 4;
        case 'RESCUING':
        case 'ARRIVED': return 3;
        case 'ON_THE_WAY':
        case 'ACCEPTED': return 2;
        case 'ASSIGNED': return 1;
        default: return 0;
      }
    })();

    const steps = [
      { label: 'Tiếp nhận', rank: 0 },
      { label: 'Giao đội', rank: 1 },
      { label: 'Đang đến', rank: 2 },
      { label: 'Hiện trường', rank: 3 },
      { label: 'Xong', rank: 4 },
    ];

    return (
      <div className="sos-stepper-wrap">
        {steps.map((st, sIdx) => {
          const isDone = stepRank > st.rank;
          const isCur = stepRank === st.rank;
          return (
            <React.Fragment key={st.rank}>
              <div className={`sos-stepper-step ${isDone ? 'completed' : isCur ? 'active' : ''}`}>
                <div className="sos-stepper-dot">
                  {isDone ? '✓' : st.rank + 1}
                </div>
                <span className="sos-stepper-label">{st.label}</span>
              </div>
              {sIdx < steps.length - 1 && (
                <div className={`sos-stepper-line ${stepRank > sIdx ? 'completed' : ''}`} />
              )}
            </React.Fragment>
          );
        })}
      </div>
    );
  };

  // Lọc các ca SOS đúng theo địa bàn quản lý của Cán bộ địa phương (LOCAL_AUTHORITY)
  const displaySosList = React.useMemo(() => {
    const isAdmin = Boolean(user?.roles?.includes('ADMIN'));
    if (isAdmin || !user) return sosList;

    const isLocalAuthority =
      Boolean(user.authority) ||
      Boolean(user.roles?.includes('LOCAL_AUTHORITY')) ||
      Boolean(user.roles?.includes('AUTHORITY'));
    if (!isLocalAuthority) return sosList;

    const stripPrefix = (str?: string) =>
      String(str || '')
        .split(',')[0]
        .split('(')[0]
        .toLowerCase()
        .replace(
          /^(ban chỉ huy pctt\s*(&\s*tkcn)?\s*(quận|huyện|phường|xã|thị xã|tp\.?|thành phố)?\s*|ubnd\s*(quận|huyện|phường|xã)?\s*|đội cứu nạn cơ động\s*(phường|xã|quận)?\s*)?/i,
          ''
        )
        .replace(/^(phường|xã|quận|huyện|thị trấn|thị xã|tp\.|thành phố|p\.|q\.)\s+/i, '')
        .trim();

    const rawOfficerArea =
      user.authority?.areaName ||
      (user.authority as any)?.jurisdictionAreaName ||
      user.authority?.department ||
      '';
    const userAreaId = user.authority?.areaId ? String(user.authority.areaId) : '';

    const matchedAreaDoc = userAreaId
      ? areas.find((a) => String(a._id) === userAreaId || a.code === userAreaId)
      : null;

    let coreKw = stripPrefix(rawOfficerArea);
    if (!coreKw && matchedAreaDoc && matchedAreaDoc.type !== 'PROVINCE') {
      coreKw = stripPrefix(matchedAreaDoc.name);
    }

    const allowedAreaIds = new Set<string>();
    const allowedKeywords = new Set<string>();

    if (userAreaId && (!matchedAreaDoc || matchedAreaDoc.type !== 'PROVINCE')) {
      allowedAreaIds.add(userAreaId);
    }

    if (coreKw && coreKw.length >= 2) {
      allowedKeywords.add(coreKw);
      if (coreKw.includes('điện bàn')) {
        allowedKeywords.add('điện bàn');
      }
      if (coreKw.includes('ngũ hành sơn')) {
        ['ngũ hành sơn', 'mỹ an', 'khuê mỹ', 'hòa quý', 'hòa hải'].forEach((k) => allowedKeywords.add(k));
      } else if (coreKw.includes('liên chiểu')) {
        ['liên chiểu', 'hòa khánh', 'hòa minh', 'hòa hiệp'].forEach((k) => allowedKeywords.add(k));
      } else if (coreKw.includes('thanh khê')) {
        ['thanh khê', 'an khê', 'xuân hà', 'thạc gián', 'chính gián', 'tân chính', 'vĩnh trung', 'tam thuận', 'hòa khê'].forEach((k) =>
          allowedKeywords.add(k)
        );
      } else if (coreKw.includes('hải châu')) {
        ['hải châu', 'hòa cường', 'thạch thang', 'phước ninh', 'bình hiên', 'bình thuận', 'nam dương', 'thuận phước', 'hòa thuận'].forEach((k) =>
          allowedKeywords.add(k)
        );
      }

      for (const a of areas) {
        if (!a.name || a.type === 'PROVINCE') continue;
        const cleanA = stripPrefix(a.name);
        if (cleanA === coreKw || (coreKw.includes('điện bàn') && cleanA.includes('điện bàn'))) {
          allowedAreaIds.add(String(a._id));
        }
      }
    }

    for (const a of areas) {
      const parentIdStr = typeof a.parentId === 'object' && a.parentId ? String((a.parentId as any)._id || '') : String(a.parentId || '');
      if (parentIdStr && allowedAreaIds.has(parentIdStr) && a.type !== 'PROVINCE') {
        allowedAreaIds.add(String(a._id));
        const childKw = stripPrefix(a.name);
        if (childKw.length >= 3) allowedKeywords.add(childKw);
      }
    }

    if (allowedAreaIds.size === 0 && allowedKeywords.size === 0) {
      return sosList;
    }

    return sosList.filter((sos) => {
      const sosAreaObj = typeof sos.areaId === 'object' && sos.areaId !== null ? (sos.areaId as any) : null;
      const sosAreaId = sosAreaObj ? String(sosAreaObj._id || '') : String(sos.areaId || '');
      const sosAreaName = sosAreaObj ? String(sosAreaObj.name || '') : '';
      const isProvinceFallbackArea =
        sosAreaName.toLowerCase().includes('thành phố đà nẵng') ||
        sosAreaName.toLowerCase() === 'đà nẵng' ||
        sosAreaObj?.type === 'PROVINCE';

      if (sosAreaId && !isProvinceFallbackArea && allowedAreaIds.has(sosAreaId)) {
        return true;
      }

      const addrLower = String(sos.address || '').toLowerCase();
      const areaNameLower = isProvinceFallbackArea ? '' : sosAreaName.toLowerCase();

      for (const kw of allowedKeywords) {
        if (kw.length >= 2 && (addrLower.includes(kw) || (areaNameLower && areaNameLower.includes(kw)))) {
          return true;
        }
      }

      return false;
    });
  }, [sosList, user, areas]);

  const normalizeWardKey = useCallback((raw?: string | null): string => {
    if (!raw) return '';
    return String(raw)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/gi, 'd')
      .toLowerCase()
      .replace(/^(phuong|xa|dac khu|thi tran|quan|huyen|thi xa|thanh pho|tp\.?)\s+/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }, []);

  // Nếu là Admin và đang chọn lọc theo xã/phường cụ thể -> lọc theo đúng đơn vị đã chọn
  const areaScopedSosList = React.useMemo(() => {
    if (!isAdmin || adminAreaFilter === 'ALL') return displaySosList;

    const selectedWardObj = adminFilterWards.find(
      (w) => w.id === adminAreaFilter || w.code === adminAreaFilter || w.name === adminAreaFilter
    );
    const targetUnitKey = normalizeWardKey(selectedWardObj?.name || adminAreaFilter);
    if (!targetUnitKey) return displaySosList;

    return displaySosList.filter((sos) => {
      const sosAreaObj = typeof sos.areaId === 'object' && sos.areaId !== null ? (sos.areaId as any) : null;
      const sosAreaId = sosAreaObj ? String(sosAreaObj._id || '') : String(sos.areaId || '');
      const matchedAreaDoc =
        sosAreaObj || (sosAreaId ? areas.find((a) => String(a._id) === sosAreaId) : null);

      if (
        selectedWardObj &&
        ((matchedAreaDoc?.code && matchedAreaDoc.code === selectedWardObj.code) ||
          (sosAreaId && sosAreaId === selectedWardObj.id))
      ) {
        return true;
      }

      const rawAreaName = matchedAreaDoc?.name || '';
      const areaUnitKey = normalizeWardKey(rawAreaName.split(',')[0]);
      const isProvinceFallback =
        matchedAreaDoc?.type === 'PROVINCE' || areaUnitKey === 'da nang';
      if (!isProvinceFallback && areaUnitKey && areaUnitKey === targetUnitKey) {
        return true;
      }

      const addressParts = String(sos.address || '')
        .split(',')
        .map((part) => normalizeWardKey(part))
        .filter(Boolean);
      return addressParts.some((partKey) => partKey === targetUnitKey);
    });
  }, [displaySosList, isAdmin, adminAreaFilter, adminFilterWards, areas, normalizeWardKey]);

  // Phân tách ca đang diễn ra (Active) và ca đã đóng (Completed / Cancelled)
  const activeSosList = areaScopedSosList.filter((s) => !['COMPLETED', 'CANCELLED', 'REJECTED'].includes(s.status));
  const activeCount = activeSosList.length;
  const criticalCount = activeSosList.filter((s) => s.priority === 'CRITICAL').length;
  const highCount = activeSosList.filter((s) => s.priority === 'HIGH').length;
  const pendingCount = areaScopedSosList.filter((s) => ['PENDING', 'VERIFIED'].includes(s.status)).length;
  const inRescueCount = areaScopedSosList.filter((s) => ['ASSIGNED', 'ACCEPTED', 'ON_THE_WAY', 'ARRIVED', 'RESCUING'].includes(s.status) && !['COMPLETED', 'CANCELLED', 'REJECTED'].includes(s.status)).length;
  const completedCount = areaScopedSosList.filter((s) => s.status === 'COMPLETED').length;
  const cancelledCount = areaScopedSosList.filter((s) => s.status === 'CANCELLED').length;
  const totalCount = areaScopedSosList.length;

  const triageFilterOptions = [
    { key: 'ALL', label: 'Tất cả', selectLabel: 'Tất cả trạng thái', count: totalCount, btnClass: 'btn-all' },
    { key: 'CRITICAL', label: 'Nguy cấp', count: criticalCount, btnClass: 'critical', dotClass: 'red' },
    { key: 'HIGH', label: 'Khẩn cấp', count: highCount, btnClass: 'high', dotClass: 'orange' },
    { key: 'PENDING', label: 'Chờ điều phối', count: pendingCount, btnClass: 'pending', dotClass: 'yellow' },
    { key: 'RESCUING', label: 'Đang cứu', count: inRescueCount, btnClass: 'active-state', dotClass: 'blue' },
    { key: 'COMPLETED', label: 'Đã xong', count: completedCount, btnClass: '', dotClass: 'green' },
    { key: 'CANCELLED', label: 'Đã hủy', count: cancelledCount, btnClass: '', dotClass: 'gray' },
  ] as const;

  const progressCounts = areaScopedSosList.reduce(
    (acc, sos) => {
      acc[getProgressCategory(sos)] += 1;
      return acc;
    },
    { PENDING: 0, ASSIGNED: 0, ON_THE_WAY: 0, RESCUING: 0, COMPLETED: 0, CANCELLED: 0 }
  );

  const progressFilterOptions = [
    { key: 'ALL', label: 'Tất cả tiến trình', count: totalCount },
    { key: 'PENDING', label: 'Chờ điều phối', count: progressCounts.PENDING },
    { key: 'ASSIGNED', label: 'Đã giao đội', count: progressCounts.ASSIGNED },
    { key: 'ON_THE_WAY', label: 'Đang di chuyển', count: progressCounts.ON_THE_WAY },
    { key: 'RESCUING', label: 'Tại hiện trường', count: progressCounts.RESCUING },
    { key: 'COMPLETED', label: 'Hoàn thành', count: progressCounts.COMPLETED },
    { key: 'CANCELLED', label: 'Đã hủy', count: progressCounts.CANCELLED },
  ] as const;

  // Tổng số người gặp nạn CẦN CỨU (chỉ tính trên các ca đang hoạt động, không cộng ca đã hủy)
  const activeVictims = activeSosList.reduce((sum, s) => sum + (s.people || 1), 0);

  // Lọc theo thanh Triage, tiến trình (Admin) và ô tìm kiếm
  const filteredSosList = areaScopedSosList.filter((sos) => {
    if (triageFilter === 'CRITICAL') {
      if (sos.priority !== 'CRITICAL') return false;
    } else if (triageFilter === 'HIGH') {
      if (sos.priority !== 'HIGH') return false;
    } else if (triageFilter === 'PENDING') {
      if (!['PENDING', 'VERIFIED'].includes(sos.status)) return false;
    } else if (triageFilter === 'RESCUING') {
      if (!['ASSIGNED', 'ACCEPTED', 'ON_THE_WAY', 'ARRIVED', 'RESCUING'].includes(sos.status)) return false;
    } else if (triageFilter === 'COMPLETED') {
      if (sos.status !== 'COMPLETED') return false;
    } else if (triageFilter === 'CANCELLED') {
      if (sos.status !== 'CANCELLED') return false;
    }
    // 'ALL' -> Hiển thị tất cả

    if (isAdmin && progressFilter !== 'ALL') {
      if (getProgressCategory(sos) !== progressFilter) return false;
    }


    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const citizenName = typeof sos.citizenId === 'object' && sos.citizenId?.fullName ? sos.citizenId.fullName.toLowerCase() : '';
      const citizenPhone = typeof sos.citizenId === 'object' && sos.citizenId?.phone ? sos.citizenId.phone.toLowerCase() : '';
      const matchCode = (sos.sosCode || '').toLowerCase().includes(q);
      const matchAddress = (sos.address || '').toLowerCase().includes(q);
      const matchDesc = (sos.description || '').toLowerCase().includes(q);
      if (!citizenName.includes(q) && !citizenPhone.includes(q) && !matchCode && !matchAddress && !matchDesc) {
        return false;
      }
    }
    return true;
  });

  const totalPages = Math.max(1, Math.ceil(filteredSosList.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedSosList = filteredSosList.slice((safePage - 1) * pageSize, safePage * pageSize);

  useEffect(() => {
    setCurrentPage(1);
  }, [triageFilter, progressFilter, searchQuery, adminAreaFilter]);

  const sosSelection = useTableSelection(
    paginatedSosList.map((s) => s._id),
    filteredSosList.map((s) => s._id)
  );

  const handleExportSosExcel = (onlySelected = false) => {
    const targetRows = onlySelected
      ? filteredSosList.filter((s) => sosSelection.selectedIds.has(s._id))
      : filteredSosList;
    if (targetRows.length === 0) {
      toast.warning('Không có dữ liệu SOS để xuất Excel.');
      return;
    }
    const statusLabelMap: Record<string, string> = {
      PENDING: 'Chờ điều phối',
      VERIFIED: 'Đã xác minh',
      ASSIGNED: 'Đã giao đội',
      ACCEPTED: 'Đội đã nhận',
      ON_THE_WAY: 'Đang di chuyển',
      ARRIVED: 'Đã tới nơi',
      RESCUING: 'Đang cứu hộ',
      COMPLETED: 'Hoàn thành',
      CANCELLED: 'Đã hủy',
    };
    const priorityLabelMap: Record<string, string> = {
      CRITICAL: 'Nguy cấp',
      HIGH: 'Khẩn cấp',
      MEDIUM: 'Trung bình',
      LOW: 'Thấp',
      UNASSESSED: 'Chưa đánh giá',
    };
    exportTableToExcel({
      title: 'DANH SÁCH YÊU CẦU CỨU HỘ KHẨN CẤP (SOS)',
      subtitle: onlySelected
        ? `Xuất ${targetRows.length} ca SOS đã chọn`
        : `Tổng hợp ${targetRows.length} ca SOS theo bộ lọc hiện tại`,
      sheetName: 'Yeu cau SOS',
      fileNamePrefix: 'Danh_sach_SOS',
      columns: [
        { header: 'STT', width: 6, align: 'center' },
        { header: 'Mã SOS', width: 16, align: 'center' },
        { header: 'Người dân', width: 24 },
        { header: 'Số điện thoại', width: 15, align: 'center' },
        { header: 'Địa chỉ hiện trường', width: 38 },
        { header: 'Loại sự cố', width: 20 },
        { header: 'Mức độ', width: 14, align: 'center' },
        { header: 'Số người', width: 11, align: 'right' },
        { header: 'Trạng thái', width: 16, align: 'center' },
        { header: 'Thời gian gửi', width: 20, align: 'center' },
      ],
      rows: targetRows.map((sos, idx) => {
        const citizenInfo = typeof sos.citizenId === 'object' && sos.citizenId !== null ? sos.citizenId : null;
        return [
          idx + 1,
          sos.sosCode || sos._id.slice(-6).toUpperCase(),
          citizenInfo?.fullName || 'Người dân',
          citizenInfo?.phone || '—',
          sos.address || '—',
          EMERGENCY_TYPE_LABELS[sos.emergencyType] || sos.emergencyType || 'Khẩn cấp',
          priorityLabelMap[sos.priority] || sos.priority || '—',
          sos.people || 1,
          statusLabelMap[sos.status] || sos.status || '—',
          sos.createdAt ? new Date(sos.createdAt).toLocaleString('vi-VN') : '—',
        ];
      }),
    });
    toast.success(`Đã xuất Excel ${targetRows.length} ca SOS.`);
  };

  const handleBulkCloseSos = async () => {
    const ids = Array.from(sosSelection.selectedIds);
    const activeIds = ids.filter((id) => {
      const item = sosList.find((s) => s._id === id);
      return item && !['COMPLETED', 'CANCELLED', 'REJECTED'].includes(item.status);
    });
    if (activeIds.length === 0) {
      toast.info('Các ca SOS đã chọn đều đã đóng hoặc hoàn thành.');
      sosSelection.clearSelection();
      return;
    }
    const { succeeded, failed } = await runBulkOperation(activeIds, (id) => completeSosRequest(id));
    if (succeeded.length > 0) {
      toast.success(`Đã đóng / hoàn thành ${succeeded.length} ca SOS.`);
    }
    if (failed.length > 0) {
      toast.error(`Không thể đóng ${failed.length} ca: ${failed[0].error}`);
    }
    sosSelection.clearSelection();
    await loadData();
    window.dispatchEvent(new CustomEvent('sos_data_updated'));
  };

  const handleBulkDeleteSos = async () => {
    const ids = Array.from(sosSelection.selectedIds);
    const { succeeded, failed } = await runBulkOperation(ids, (id) => deleteSosRequestApi(id));
    if (succeeded.length > 0) {
      const deletedSet = new Set(succeeded);
      setSosList((prev) => prev.filter((item) => !deletedSet.has(item._id)));
      if (selectedSosDetail && deletedSet.has(selectedSosDetail._id)) {
        setSelectedSosDetail(null);
      }
      toast.success(`Đã xóa ${succeeded.length} ca SOS.`);
    }
    if (failed.length > 0) {
      toast.error(`Không thể xóa ${failed.length} ca: ${failed[0].error}`);
    }
    sosSelection.clearSelection();
    await loadData();
    window.dispatchEvent(new CustomEvent('sos_data_updated'));
  };

  const formatTimeAgo = (dateStr: string) => {
    if (!dateStr) return 'Vừa xong';
    const diffMs = Date.now() - new Date(dateStr).getTime();
    const diffMin = Math.max(0, Math.floor(diffMs / 60000));
    if (diffMin < 1) return 'Vừa xong';
    if (diffMin < 60) return `${diffMin} phút trước`;
    const diffHour = Math.floor(diffMin / 60);
    if (diffHour < 24) return `${diffHour} giờ trước`;
    return `${Math.floor(diffHour / 24)} ngày trước`;
  };

  return (
    <div className="sos-views-container warm-executive-theme">
      {/* ============================================================
          THANH CHỈ SỐ NHANH: NÚT BẢN ĐỒ CHI TIẾT & SỐ NGƯỜI GẶP NẠN
          ============================================================ */}
      <div className="sos-top-strip">
        <div className="sos-scope-tabs">
          <button
            type="button"
            className="sos-btn sos-btn--primary sos-btn--sm"
            onClick={() => onOpenMap()}
            title="Mở ngay Bản đồ Điều hành Tác chiến"
          >
            <Compass size={14} />
            <span>Bản đồ chi tiết</span>
            <span className="sos-scope-badge" title="Số lượng ca khẩn cấp đang diễn ra trên bản đồ">
              {activeCount}
            </span>
          </button>
        </div>

        <div className="sos-victims-summary">
          <strong>Tổng số người cần cứu:</strong>
          <strong className="sos-victims-summary-value">
            {activeVictims} người
          </strong>
        </div>
      </div>

      {/* ============================================================
            BẢNG DỮ LIỆU TÁC CHIẾN CỨU NẠN (CÙNG PHONG CÁCH WARM EXECUTIVE)
            ============================================================ */}
      <div className="executive-table-card">
        {/* Toolbar: Triage Filters, Search, Action Buttons */}
        <div className={`executive-table-toolbar ${isAdmin ? 'is-admin-toolbar' : ''}`}>
          {/* Bộ lọc trạng thái SOS: Admin dùng dropdown gọn (trạng thái + tiến trình + xã/phường + tìm kiếm đều trên 1 hàng), địa phương hiện thanh ngang */}
          {isAdmin ? (
            <>
              <select
                className={`sos-status-filter-select ${triageFilter !== 'ALL' ? 'has-filter' : ''}`}
                value={triageFilter}
                onChange={(e) => setTriageFilter(e.target.value as typeof triageFilter)}
                title="Lọc yêu cầu SOS theo mức độ / trạng thái"
              >
                {triageFilterOptions.map((opt) => (
                  <option key={opt.key} value={opt.key}>
                    {'selectLabel' in opt ? opt.selectLabel : opt.label} ({opt.count})
                  </option>
                ))}
              </select>

              <select
                className={`sos-status-filter-select ${progressFilter !== 'ALL' ? 'has-filter' : ''}`}
                value={progressFilter}
                onChange={(e) => setProgressFilter(e.target.value as typeof progressFilter)}
                title="Lọc yêu cầu SOS theo tiến trình tác chiến"
              >
                {progressFilterOptions.map((opt) => (
                  <option key={opt.key} value={opt.key}>
                    {opt.label} ({opt.count})
                  </option>
                ))}
              </select>

              <DaNangAreaSelect
                wards={adminFilterWards}
                loading={adminFilterWardsLoading}
                value={adminAreaFilter}
                onChange={setAdminAreaFilter}
                title="Lọc yêu cầu SOS theo địa bàn Đà Nẵng"
              />
            </>
          ) : (
            <div className="executive-triage-pills">
              {triageFilterOptions.map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  className={`triage-btn ${opt.btnClass} ${triageFilter === opt.key ? 'active' : ''}`.trim()}
                  onClick={() => setTriageFilter(opt.key)}
                >
                  {'dotClass' in opt && opt.dotClass && <span className={`dot-mini ${opt.dotClass}`} />}
                  {opt.label} ({opt.count})
                </button>
              ))}
            </div>
          )}

          {/* Ô tìm kiếm */}
          <div className={`executive-search-input-wrap ${isAdmin ? 'is-admin-search' : ''}`}>
            <Search size={14} className="search-icon" />
            <input
              type="text"
              placeholder="Tìm theo tên, SĐT, địa chỉ, mã..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="executive-search-input"
            />
            {searchQuery && (
              <button
                type="button"
                className="search-clear-btn"
                onClick={() => setSearchQuery('')}
                title="Xóa tìm kiếm"
              >
                <X size={12} />
              </button>
            )}
          </div>

          <ExcelExportButton
            onClick={() => handleExportSosExcel(false)}
            disabled={filteredSosList.length === 0}
            title="Xuất danh sách SOS đang hiển thị ra Excel (.xlsx)"
          />
        </div>

        {/* Thanh thao tác hàng loạt khi chọn dòng */}
        <TableBulkActionBar
          selectedCount={sosSelection.selectedCount}
          totalFilteredCount={filteredSosList.length}
          unitLabel="ca SOS"
          onSelectAllFiltered={sosSelection.selectAllFiltered}
          onClearSelection={sosSelection.clearSelection}
          onExportSelected={() => handleExportSosExcel(true)}
          onCloseSelected={handleBulkCloseSos}
          closeLabel="Đóng ca đã chọn"
          closeConfirmTitle={`Đóng ${sosSelection.selectedCount} ca SOS đã chọn?`}
          closeConfirmDesc="Các ca đang hoạt động sẽ được chuyển sang trạng thái Hoàn thành / Đóng."
          onDeleteSelected={handleBulkDeleteSos}
          deleteLabel="Xóa đã chọn"
        />

        {/* Banner tác vụ dọn dẹp khi đang xem các ca đã hủy */}
        {triageFilter === 'CANCELLED' && cancelledCount > 0 && (
          <div className="sos-cancelled-banner">
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <AlertTriangle size={16} color="#dc2626" />
              <span>
                Đang hiển thị <strong>{cancelledCount} ca</strong> đã hủy/báo nhầm. Bạn có thể dọn dẹp để làm sạch danh sách.
              </span>
            </div>
            <button
              type="button"
              className="sos-btn sos-btn--danger sos-btn--sm"
              onClick={handleClearAllCancelled}
              title="Xóa vĩnh viễn toàn bộ các ca đã hủy để làm sạch danh sách"
            >
              <Trash2 size={13} />
              <span>Dọn sạch {cancelledCount} ca đã hủy</span>
            </button>
          </div>
        )}

        {/* Table */}
        <div className="executive-table-scroll">
          <table className="executive-table">
            <thead>
              <tr>
                <th className="sos-checkbox-col">
                  <TableSelectAllCheckbox
                    checked={sosSelection.allVisibleSelected}
                    indeterminate={sosSelection.someVisibleSelected}
                    disabled={filteredSosList.length === 0}
                    onChange={sosSelection.toggleSelectVisible}
                  />
                </th>
                <th style={{ width: '14%' }}>Mã sự cố</th>
                <th style={{ width: '21%' }}>Người dân &amp; Liên hệ</th>
                <th style={{ width: '18%' }}>Địa điểm hiện trường</th>
                <th style={{ width: '9%' }}>Nạn nhân</th>
                <th style={{ width: '15%' }}>Đội phụ trách</th>
                <th style={{ width: '13%', textAlign: 'center' }}>Tiến trình</th>
                <th style={{ width: '10%', textAlign: 'center' }}>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {loading && displaySosList.length === 0 ? (
                <tr>
                  <td colSpan={8} style={{ textAlign: 'center', padding: '16px 20px' }}>
                    <SyncLogoLoader size="md" message="Đang nạp dữ liệu cứu nạn..." />
                  </td>
                </tr>
              ) : filteredSosList.length === 0 ? (
                <tr>
                  <td colSpan={8} style={{ textAlign: 'center', padding: '45px 20px' }}>
                    <div style={{ maxWidth: 460, margin: '0 auto' }}>
                      <span style={{ fontSize: 36, display: 'block', marginBottom: 8 }}>
                        {triageFilter === 'ACTIVE_ALL' && totalCount > 0 ? '✨' : '🛡️'}
                      </span>
                      <p style={{ margin: 0, fontWeight: 800, fontSize: 16, color: 'var(--sos-text-primary)' }}>
                        {triageFilter === 'ACTIVE_ALL' && totalCount > 0
                          ? 'Hiện không có ca cứu nạn nào đang diễn ra'
                          : 'Không có yêu cầu cứu hộ nào phù hợp với bộ lọc hiện tại'}
                      </p>
                      <p style={{ margin: '8px 0 16px', fontSize: 13, color: 'var(--sos-text-secondary)', lineHeight: 1.5 }}>
                        {triageFilter === 'ACTIVE_ALL' && totalCount > 0
                          ? `Khu vực hiện tại an toàn. Đang có ${totalCount} ca được lưu trữ trong hệ thống (${completedCount} ca đã hoàn thành). Dữ liệu vẫn còn nguyên vẹn.`
                          : 'Thử chuyển sang tab khác hoặc xóa từ khóa tìm kiếm.'}
                      </p>
                      {totalCount > 0 && (
                        <div style={{ display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap' }}>
                          {completedCount > 0 && (
                            <button
                              type="button"
                              className="sos-btn sos-btn--outline sos-btn--sm"
                              onClick={() => setTriageFilter('COMPLETED')}
                            >
                              Xem {completedCount} ca đã hoàn thành
                            </button>
                          )}
                          <button
                            type="button"
                            className="sos-btn sos-btn--outline sos-btn--sm"
                            onClick={() => {
                              setTriageFilter('ALL');
                              setProgressFilter('ALL');
                            }}
                          >
                            Xem tất cả lịch sử ({totalCount} ca)
                          </button>
                        </div>
                      )}
                    </div>
                  </td>
                </tr>
              ) : (
                paginatedSosList.map((sos) => {
                  const citizenInfo = typeof sos.citizenId === 'object' && sos.citizenId !== null ? sos.citizenId : null;
                  const citizenName = citizenInfo?.fullName || 'Người dân';
                  const citizenPhone = citizenInfo?.phone;
                  const citizenAvatar = citizenInfo?.avatarUrl;
                  const isCritical = sos.priority === 'CRITICAL';
                  const rowPhotos = Array.from(
                    new Set(
                      [
                        ...(Array.isArray(sos.images) ? sos.images : []),
                        ...(sos.imageUrl ? [sos.imageUrl] : []),
                      ].filter((url): url is string => Boolean(url && typeof url === 'string'))
                    )
                  );
                  const hasPhoto = rowPhotos.length > 0;
                  const timeAgoText = formatTimeAgo(sos.createdAt);
                  const isRescuer = Array.isArray(citizenInfo?.roles) && citizenInfo.roles.includes('RESCUER');

                  return (
                    <tr
                      key={sos._id}
                      className={`executive-table-row ${selectedSosDetail?._id === sos._id ? 'is-selected' : ''}`}
                      onClick={() => setSelectedSosDetail(sos)}
                      title="Bấm để mở bảng chi tiết điều phối bên phải"
                      style={{ cursor: 'pointer' }}
                    >
                      <td className="sos-checkbox-col" onClick={(e) => e.stopPropagation()}>
                        <TableRowCheckbox
                          checked={sosSelection.isSelected(sos._id)}
                          onChange={() => sosSelection.toggleRow(sos._id)}
                          ariaLabel={`Chọn ca ${sos.sosCode}`}
                        />
                      </td>
                      {/* 1. Mã sự cố */}
                      <td>
                        <div className="table-code-cell">
                          <div className="code-line">
                            {isCritical && <span className="beacon-radar-dot" />}
                            <span className="code-mono">{sos.sosCode}</span>
                            {(sos.priority === 'UNASSESSED' || sos.aiAssessment?.status === 'COMPLETED') && (
                              <span
                                style={{
                                  fontSize: 10,
                                  fontWeight: 800,
                                  padding: '1px 5px',
                                  borderRadius: 4,
                                  marginLeft: 4,
                                  background: sos.priority === 'UNASSESSED' ? 'var(--dm-orange-bg)' : 'var(--dm-purple-bg)',
                                  color: sos.priority === 'UNASSESSED' ? 'var(--dm-orange-text)' : 'var(--dm-purple-text)',
                                }}
                                title={(sos.riskAssessment?.reasons || sos.aiAssessment?.reasons || []).join(' • ')}
                              >
                                {sos.priority === 'UNASSESSED'
                                  ? sos.aiAssessment?.status === 'PENDING' ? 'AI đang phân tích' : 'Cần phân loại'
                                  : 'AI'}
                              </span>
                            )}
                          </div>
                          <div className="meta-line">
                            <span className="time-text">{timeAgoText}</span>
                            <div className="meta-badges-row">
                              <span className="source-pill">
                                {isRescuer ? 'RESCUER' : 'CITIZEN'}
                              </span>
                              {sos.isSecondaryRequest ? (
                                <span
                                  className="source-pill secondary-pill"
                                  title="Ca cứu hộ bổ sung / Báo nạn hộ người thân tại vị trí khác"
                                >
                                  BÁO HỘ
                                </span>
                              ) : null}
                              {sos.repeatCount && sos.repeatCount > 1 ? (
                                <span
                                  className="source-pill repeat-pill"
                                  title={`Người dân đã gửi lại ${sos.repeatCount} lần tại cùng vị trí này`}
                                >
                                  BÁO LẠI {sos.repeatCount} LẦN
                                </span>
                              ) : null}
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* 2. Người dân & Liên hệ */}
                      <td>
                        <div className="table-citizen-cell">
                          <div className="citizen-avatar">
                            <SafeAvatar src={citizenAvatar} name={citizenName} />
                          </div>
                          <div className="citizen-meta">
                            <span className="citizen-name" title={citizenName}>{citizenName}</span>
                            {/* Số điện thoại chính */}
                            {sos.contactPhone ? (
                              <a
                                href={`tel:${sos.contactPhone}`}
                                className="citizen-phone-link"
                                title="Số chính liên hệ trực tiếp tại điểm ngập"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <Phone size={10} />
                                <span>{sos.contactPhone}</span>
                                <span className="phone-tag-badge primary">Chính</span>
                              </a>
                            ) : citizenPhone ? (
                              <a
                                href={`tel:${citizenPhone}`}
                                className="citizen-phone-link"
                                title="Số điện thoại tài khoản người dân"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <Phone size={10} />
                                <span>{citizenPhone}</span>
                                <span className="phone-tag-badge primary">Hồ sơ</span>
                              </a>
                            ) : (
                              <span className="no-phone-text">Chưa có SĐT</span>
                            )}

                            {/* Số điện thoại dự phòng hoặc người thân */}
                            {sos.secondaryPhone && sos.secondaryPhone !== sos.contactPhone && sos.secondaryPhone !== citizenPhone ? (
                              <a
                                href={`tel:${sos.secondaryPhone}`}
                                className="citizen-phone-link secondary-phone"
                                title="SĐT dự phòng hoặc người thân"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <PhoneCall size={10} />
                                <span>{sos.secondaryPhone}</span>
                                <span className="phone-tag-badge secondary">Người thân</span>
                              </a>
                            ) : null}
                          </div>
                        </div>
                      </td>

                      {/* 3. Địa điểm hiện trường */}
                      <td>
                        <div className="table-location-cell">
                          <div className="location-line">
                            <MapPin size={13} className="pin-icon" />
                            <span className="address-text">{sos.address}</span>
                          </div>
                          {hasPhoto && (
                            <button
                              type="button"
                              className="photo-preview-chip"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (rowPhotos.length > 0) {
                                  setPreviewPhotos({
                                    images: rowPhotos,
                                    activeIndex: 0,
                                    title: `Sự cố ${sos.sosCode}`,
                                  });
                                }
                              }}
                              title="Bấm để xem ảnh hiện trường"
                            >
                              <Camera size={11} />
                              <span>Xem ảnh ({rowPhotos.length})</span>
                            </button>
                          )}
                        </div>
                      </td>

                      {/* 4. Nạn nhân */}
                      <td>
                        <div className={`victims-pill ${sos.people > 2 ? 'high-danger' : ''}`}>
                          <Users size={12} />
                          <span>{sos.people} người</span>
                        </div>
                      </td>

                      {/* 5. Đội phụ trách (THÔNG TIN ĐỘI NÀO ĐI CỨU) */}
                      <td>
                        {(() => {
                          const teamName = getAssignedTeamName(sos);
                          const leader = getAssignedLeader(sos);
                          if (teamName) {
                            const displayTeamName =
                              teamName.replace(/\s*\([^)]*\)\s*$/, '').trim() || teamName;
                            return (
                              <div className="table-team-cell">
                                <span className="table-team-name" title={teamName}>
                                  <span className="line-clamp-1">{displayTeamName}</span>
                                </span>
                                {leader?.name && (
                                  <span className="table-team-leader line-clamp-1">
                                    Chỉ huy: {leader.name}
                                  </span>
                                )}
                              </div>
                            );
                          }
                          return (
                            <span className="table-team-unassigned">
                              <Clock size={11} />
                              <span>Chờ điều đội</span>
                            </span>
                          );
                        })()}
                      </td>

                      {/* 6. Tiến trình tác chiến */}
                      <td style={{ textAlign: 'center' }}>
                        {(() => {
                          const effStatus = getEffectiveStatus(sos);
                          if (effStatus === 'COMPLETED') {
                            return (
                              <span className="table-progress-pill completed">
                                <CheckCircle2 size={11} /> Hoàn thành
                              </span>
                            );
                          }
                          if (['ARRIVED', 'RESCUING', 'IN_PROGRESS'].includes(effStatus)) {
                            return (
                              <span className="table-progress-pill rescuing">
                                <LifeBuoy size={11} /> Tại hiện trường
                              </span>
                            );
                          }
                          if (['ON_THE_WAY', 'EN_ROUTE', 'DISPATCHED'].includes(effStatus)) {
                            return (
                              <span className="table-progress-pill enroute">
                                <Truck size={11} /> Đang di chuyển
                              </span>
                            );
                          }
                          if (effStatus === 'ACCEPTED' || effStatus === 'ASSIGNED') {
                            return (
                              <span className="table-progress-pill assigned">
                                <Clock size={11} /> Đã giao đội
                              </span>
                            );
                          }
                          if (effStatus === 'CANCELLED' || effStatus === 'REJECTED') {
                            return (
                              <span
                                className="table-progress-pill cancelled"
                                title="Người dân đã xác nhận an toàn hoặc hủy yêu cầu"
                              >
                                <XCircle size={11} /> Đã hủy
                              </span>
                            );
                          }
                          return (
                            <span className="table-progress-pill pending">
                              <Clock size={11} /> Chờ điều phối
                            </span>
                          );
                        })()}
                      </td>


                      {/* 7. Thao tác mở panel 4/10 */}
                      <td style={{ textAlign: 'center' }}>
                        <div style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}>
                          <button
                            type="button"
                            className={
                              selectedSosDetail?._id === sos._id
                                ? 'sos-btn sos-btn--primary sos-btn--xs'
                                : 'sos-btn sos-btn--outline sos-btn--xs'
                            }
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedSosDetail(sos);
                            }}
                            title="Xem đầy đủ chi tiết điều phối bên phải (4/10)"
                          >
                            <span>Chi tiết</span>
                            <ChevronRight size={12} />
                          </button>
                          {['CANCELLED', 'REJECTED'].includes(sos.status) && (
                            <button
                              type="button"
                              className="sos-btn sos-btn--ghost sos-btn--xs"
                              onClick={(e) => { e.stopPropagation(); handleDeleteSingleSos(sos._id, sos.sosCode); }}
                              title="Xóa ca"
                            >
                              <Trash2 size={12} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Thanh phân trang & tổng số người cần cứu ở chân bảng */}
        <div className="sos-pagination">
          <div className="sos-pagination-left">
            <span>
              Hiển thị{' '}
              <strong>
                {filteredSosList.length > 0 ? (safePage - 1) * pageSize + 1 : 0}
              </strong>{' '}
              -{' '}
              <strong>
                {Math.min(safePage * pageSize, filteredSosList.length)}
              </strong>{' '}
              trên tổng số <strong>{filteredSosList.length}</strong> yêu cầu · Tổng{' '}
              <strong>{activeVictims}</strong> người cần cứu
            </span>

            <select
              className="sos-page-size-select"
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setCurrentPage(1);
              }}
            >
              <option value={10}>10 dòng / trang</option>
              <option value={20}>20 dòng / trang</option>
              <option value={50}>50 dòng / trang</option>
            </select>
          </div>

          <div className="sos-pagination-nav">
            <button
              type="button"
              className="sos-page-btn"
              disabled={safePage <= 1}
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              title="Trang trước"
            >
              <ChevronLeft size={14} />
            </button>

            {Array.from({ length: totalPages }, (_, i) => i + 1).map((pg) => {
              if (
                pg === 1 ||
                pg === totalPages ||
                (pg >= safePage - 1 && pg <= safePage + 1)
              ) {
                return (
                  <button
                    key={pg}
                    type="button"
                    className={'sos-page-btn ' + (pg === safePage ? 'active' : '')}
                    onClick={() => setCurrentPage(pg)}
                  >
                    {pg}
                  </button>
                );
              }
              return null;
            })}

            <button
              type="button"
              className="sos-page-btn"
              disabled={safePage >= totalPages}
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              title="Trang sau"
            >
              <ChevronRight size={14} />
            </button>
          </div>
        </div>
      </div>

      {/* ============================================================
          PANEL CHI TIẾT TOÀN DIỆN (CHUẨN CHRONICLE DETAIL SHEET)
          ============================================================ */}
      <DetailSheet
        open={Boolean(selectedSosDetail)}
        onOpenChange={(open) => {
          if (!open) setSelectedSosDetail(null);
        }}
        size="xl"
        icon={<AlertTriangle className="size-4" />}
        title={
          selectedSosDetail ? (
            <span className="sos-panel-code">{selectedSosDetail.sosCode}</span>
          ) : (
            ''
          )
        }
        badges={
          selectedSosDetail && (
            <>
              {/* Badge phân biệt RESCUER hay CITIZEN */}
              {(() => {
                const detailCitizen =
                  typeof selectedSosDetail.citizenId === 'object' && selectedSosDetail.citizenId !== null
                    ? selectedSosDetail.citizenId
                    : null;
                const isDetailRescuer =
                  Array.isArray(detailCitizen?.roles) && detailCitizen.roles.includes('RESCUER');
                return (
                  <span className="source-tag">
                    {isDetailRescuer ? 'RESCUER' : 'CITIZEN'}
                  </span>
                );
              })()}

              {/* Badge Báo lại nhiều lần */}
              {selectedSosDetail.repeatCount && selectedSosDetail.repeatCount > 1 ? (
                <span
                  className="source-pill repeat-pill"
                  title={`Người dân đã gửi lại ${selectedSosDetail.repeatCount} lần tại cùng vị trí này`}
                >
                  BÁO LẠI {selectedSosDetail.repeatCount} LẦN
                </span>
              ) : null}

              {/* Badge Báo hộ người thân */}
              {selectedSosDetail.isSecondaryRequest ? (
                <span
                  className="source-pill secondary-pill"
                  title="Ca cứu hộ bổ sung / Báo nạn hộ người thân tại vị trí khác"
                >
                  BÁO HỘ
                </span>
              ) : null}

              <span className={`sos-panel-priority ${selectedSosDetail.priority.toLowerCase()}`}>
                {selectedSosDetail.priority === 'UNASSESSED'
                  ? 'CHỜ PHÂN LOẠI'
                  : selectedSosDetail.priority === 'CRITICAL'
                    ? 'NGUY CẤP'
                    : selectedSosDetail.priority === 'HIGH'
                      ? 'KHẨN CẤP'
                      : selectedSosDetail.priority === 'LOW'
                        ? 'THẤP'
                        : 'TRUNG BÌNH'}
              </span>
            </>
          )
        }
        footer={
          selectedSosDetail && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {getEffectiveStatus(selectedSosDetail) !== 'COMPLETED' && (
                  getEffectiveStatus(selectedSosDetail) === 'CANCELLED' ? (
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '6px 12px',
                        borderRadius: 8,
                        background: 'var(--dm-surface-muted)',
                        border: '1px solid var(--dm-border-strong)',
                        color: 'var(--dm-text-secondary)',
                        fontSize: 12.5,
                        fontWeight: 700,
                      }}
                    >
                      <XCircle size={15} color="#64748b" />
                      <span>Đã hủy / Tự an toàn</span>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="sos-btn sos-btn--primary sos-btn--sm"
                      onClick={() => {
                        const targetId = selectedSosDetail._id;
                        setSelectedSosDetail(null);
                        onOpenMap(targetId);
                      }}
                      title="Mở ngay trên Bản đồ tác chiến"
                    >
                      <Compass size={15} />
                      <span>Bản đồ tác chiến</span>
                    </button>
                  )
                )}
              </div>
              <button
                type="button"
                className="sos-btn sos-btn--outline sos-btn--sm"
                onClick={() => setSelectedSosDetail(null)}
              >
                Đóng
              </button>
            </>
          )
        }
      >
        {selectedSosDetail && (
          <div className="sos-panel-body">
            {/* BLOCK 0: PHÂN TÍCH SOS BẰNG AI */}
            {(selectedSosDetail.aiAssessment || selectedSosDetail.riskAssessment) && (
              <div className="sos-panel-card" style={{ background: 'linear-gradient(135deg, #f8fafc 0%, #f0f9ff 100%)', borderColor: 'var(--dm-blue-border)' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <div className="sos-panel-card-title" style={{ marginBottom: 0 }}>
                    <span>✨</span>
                    <span>PHÂN TÍCH SOS BẰNG AI</span>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span
                      style={{
                        fontSize: 11.5,
                        fontWeight: 900,
                        padding: '2px 8px',
                        borderRadius: 6,
                        background: selectedSosDetail.priority === 'CRITICAL'
                          ? 'var(--dm-red-bg)'
                          : selectedSosDetail.priority === 'HIGH'
                            ? 'var(--dm-orange-bg)'
                            : 'var(--dm-amber-bg)',
                        color: selectedSosDetail.priority === 'CRITICAL'
                          ? 'var(--dm-red-text)'
                          : selectedSosDetail.priority === 'HIGH'
                            ? 'var(--dm-orange-text)'
                            : 'var(--dm-amber-text)',
                      }}
                    >
                      {selectedSosDetail.priority === 'UNASSESSED' ? 'CHƯA PHÂN LOẠI' : selectedSosDetail.priority}
                    </span>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const res = await reanalyzeSosAiApi(selectedSosDetail._id);
                          if (res?.success && res.data) {
                            setSelectedSosDetail(res.data);
                            loadData();
                          }
                        } catch { }
                      }}
                      style={{
                        fontSize: 10.5,
                        fontWeight: 800,
                        padding: '2px 7px',
                        borderRadius: 5,
                        border: '1px solid var(--dm-purple-border)',
                        background: 'var(--dm-surface)',
                        color: 'var(--dm-purple-text)',
                        cursor: 'pointer',
                      }}
                      title="Chạy lại phân tích AI Gemini cho ca này"
                    >
                      Phân tích lại AI
                    </button>
                  </div>
                </div>
                <div style={{ marginTop: 5, fontSize: 10.5, color: 'var(--dm-text-secondary)' }}>
                  {selectedSosDetail.priorityLockedByAuthority
                    ? 'Mức ưu tiên đã được cán bộ xác minh.'
                    : selectedSosDetail.priority === 'UNASSESSED'
                      ? 'Chưa có mức ưu tiên; cần AI phân tích hoặc cán bộ phân loại thủ công.'
                      : 'Mức ưu tiên hiện tại do AI đề xuất.'}
                  {selectedSosDetail.riskAssessment?.priorityOutdatedByNewInfo &&
                    ' Thông tin SOS đã thay đổi sau khi xác minh; cần cán bộ xem lại mức ưu tiên.'}
                  {selectedSosDetail.aiAssessment?.status === 'PENDING' && ' AI đang phân tích; kết quả chưa hoàn tất.'}
                  {selectedSosDetail.aiAssessment?.status === 'FAILED' && ' AI phân tích thất bại; cần cán bộ đánh giá thủ công.'}
                  {selectedSosDetail.aiAssessment?.status === 'UNAVAILABLE' && ' AI chưa được cấu hình; cần cán bộ đánh giá thủ công.'}
                </div>
                {(selectedSosDetail.riskAssessment?.reasons || selectedSosDetail.aiAssessment?.reasons || []).length > 0 && (
                  <ul style={{ margin: '8px 0 0', paddingLeft: 16, fontSize: 12, color: 'var(--dm-text-secondary)', lineHeight: 1.45 }}>
                    {(selectedSosDetail.riskAssessment?.reasons || selectedSosDetail.aiAssessment?.reasons || []).map((r, i) => (
                      <li key={i}>{r}</li>
                    ))}
                  </ul>
                )}
                {selectedSosDetail.aiAssessment?.status === 'COMPLETED' && (
                  <div style={{ marginTop: 7, paddingTop: 6, borderTop: '1px solid var(--dm-blue-border)', fontSize: 11, color: 'var(--dm-purple-text)' }}>
                    AI đề xuất: {selectedSosDetail.aiAssessment.recommendedPriority || 'chưa phân loại'}
                    {selectedSosDetail.aiAssessment.confidence && ` • Mức chắc chắn tự đánh giá: ${selectedSosDetail.aiAssessment.confidence.toLowerCase()} (chưa hiệu chuẩn)`}
                    {selectedSosDetail.aiAssessment.evidence?.length ? (
                      <div style={{ marginTop: 3, color: 'var(--dm-text-secondary)' }}>Căn cứ AI: {selectedSosDetail.aiAssessment.evidence.join(' • ')}</div>
                    ) : null}
                    {selectedSosDetail.aiAssessment.unknowns?.length ? (
                      <div style={{ marginTop: 3, color: 'var(--dm-amber-text)' }}>Chưa rõ: {selectedSosDetail.aiAssessment.unknowns.join(' • ')}</div>
                    ) : null}
                  </div>
                )}
              </div>
            )}

            {/* BLOCK 1: LỰC LƯỢNG CỨU HỘ PHỤ TRÁCH (THÔNG TIN ĐỘI NÀO ĐI CỨU) */}
            <div className="sos-panel-card rescue-team-card">
              <div className="sos-panel-card-title">
                <span>LỰC LƯỢNG CỨU HỘ PHỤ TRÁCH (XUẤT KÍCH)</span>
              </div>

              {getEffectiveStatus(selectedSosDetail) === 'CANCELLED' ? (
                <div style={{ background: 'var(--dm-surface-subtle)', border: '1px solid var(--dm-border-strong)', borderRadius: 8, padding: '12px 14px', marginTop: 4 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--dm-text-secondary)', fontWeight: 800, fontSize: 13 }}>
                    <XCircle size={15} color="#64748b" />
                    <span>Yêu cầu cứu nạn đã hủy (An toàn)</span>
                  </div>
                  <p style={{ margin: '6px 0 0', fontSize: 12, color: 'var(--dm-text-muted)', lineHeight: 1.5 }}>
                    Người dân đã xác nhận tự thoát hiểm an toàn hoặc hủy bỏ yêu cầu cứu nạn trên ứng dụng di động. Không cần điều động thêm lực lượng.
                  </p>
                </div>
              ) : selectedSosDetail.assignment ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 800, fontSize: 13.5, color: 'var(--dm-text-strong)', minWidth: 0 }}>
                        <Shield size={14} color="#0284c7" style={{ flexShrink: 0 }} />
                        <span>{getAssignedTeamName(selectedSosDetail) || 'Đội cứu hộ tác chiến'}</span>
                      </div>
                      <span className="sos-team-status-badge" style={{ flexShrink: 0 }}>
                        {getEffectiveStatus(selectedSosDetail) === 'COMPLETED' ? 'Đã xong' : getEffectiveStatus(selectedSosDetail) === 'CANCELLED' ? 'Đã hủy' : 'Đang tác chiến'}
                      </span>
                    </div>
                    {getAssignedVehicle(selectedSosDetail) && (
                      <div style={{ fontSize: 12, color: 'var(--dm-text-strong)', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
                        <Truck size={14} color="#0284c7" style={{ flexShrink: 0 }} />
                        <span>Phương tiện: <strong>{getAssignedVehicle(selectedSosDetail)}</strong></span>
                      </div>
                    )}
                  </div>

                  {/* Chỉ huy đội & SĐT gọi trực tiếp */}
                  {getAssignedLeader(selectedSosDetail) && (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: 'var(--dm-surface)', padding: '6px 10px', borderRadius: 8, border: '1px solid var(--dm-blue-border)' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <Users size={13} color="#0284c7" />
                        <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--dm-text-body)' }}>
                          Chỉ huy: {getAssignedLeader(selectedSosDetail)?.name}
                        </span>
                      </div>
                      {getAssignedLeader(selectedSosDetail)?.phone && (
                        <a
                          href={`tel:${getAssignedLeader(selectedSosDetail)?.phone}`}
                          className="btn-call-team"
                          title="Gọi trực tiếp cho chỉ huy đội cứu hộ"
                        >
                          <Phone size={11} />
                          <span>{getAssignedLeader(selectedSosDetail)?.phone}</span>
                        </a>
                      )}
                    </div>
                  )}

                  {/* Danh sách vật tư kho khu vực đã cấp phát */}
                  {Array.isArray(selectedSosDetail.assignment.supplies) && selectedSosDetail.assignment.supplies.length > 0 && (
                    <div style={{ marginTop: 2, paddingTop: 6, borderTop: '1px dashed var(--dm-blue-border)' }}>
                      <div style={{ fontSize: 11, fontWeight: 800, color: 'var(--dm-blue-text)', textTransform: 'uppercase', marginBottom: 4, display: 'flex', alignItems: 'center', gap: 4 }}>
                        <Package size={12} />
                        <span>Vật tư kho khu vực đã cấp phát:</span>
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                        {selectedSosDetail.assignment.supplies.map((s: any, sIdx: number) => (
                          <span key={sIdx} className="sos-supply-chip">
                            {s.name} (<strong>{s.quantity}</strong> {s.unit})
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div style={{ background: 'var(--dm-amber-bg)', border: '1px solid var(--dm-amber-border)', borderRadius: 8, padding: '10px 12px', marginTop: 4 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--dm-amber-text)', fontWeight: 800, fontSize: 12.5 }}>
                    <span>Chưa phân công đội cứu hộ</span>
                  </div>
                  <p style={{ margin: '4px 0 8px', fontSize: 11.5, color: 'var(--dm-amber-text)', lineHeight: 1.4 }}>
                    Ca SOS này đang chờ ban chỉ huy điều động lực lượng và phương tiện từ bản đồ tác chiến.
                  </p>
                  <button
                    type="button"
                    className="btn-dispatch-now"
                    onClick={() => {
                      const targetId = selectedSosDetail._id;
                      setSelectedSosDetail(null);
                      onOpenMap(targetId);
                    }}
                  >
                    <Compass size={13} />
                    <span>Mở Bản Đồ &amp; Điều Động Ngay</span>
                  </button>
                </div>
              )}
            </div>

            {/* BLOCK 2: TIẾN TRÌNH CỨU NẠN & ĐIỀU PHỐI (STEPPER) */}
            <div className="sos-panel-card">
              <div className="sos-panel-card-title">
                <Compass size={15} color="#0284c7" />
                <span>TIẾN TRÌNH CỨU NẠN &amp; ĐIỀU PHỐI</span>
              </div>
              {renderStepper(getEffectiveStatus(selectedSosDetail))}
            </div>

            {/* BLOCK 4: THÔNG TIN NGƯỜI BÁO & NẠN NHÂN (KHÔI PHỤC TOÀN BỘ 100% CÁC TRƯỜNG FORM CŨ) */}
            <div className="sos-panel-card">
              <div className="sos-panel-card-title">
                <Users size={15} color="#0284c7" />
                <span>THÔNG TIN NGƯỜI BÁO &amp; NẠN NHÂN</span>
              </div>

              {/* Banner Profile Người Dân */}
              <div className="sos-citizen-profile-banner">
                <div className="sos-citizen-avatar-large">
                  <SafeAvatar
                    src={typeof selectedSosDetail.citizenId === 'object' ? selectedSosDetail.citizenId?.avatarUrl : undefined}
                    name={typeof selectedSosDetail.citizenId === 'object' ? selectedSosDetail.citizenId?.fullName || '' : ''}
                  />
                </div>
                <div className="sos-citizen-profile-info">
                  <div className="profile-name-row">
                    <span className="profile-name">
                      {typeof selectedSosDetail.citizenId === 'object' && selectedSosDetail.citizenId?.fullName
                        ? selectedSosDetail.citizenId.fullName
                        : 'Người dân'}
                    </span>
                    <span className="profile-verified-badge">Tài khoản xác thực</span>
                  </div>
                  <div className="profile-sub-badges">
                    {typeof selectedSosDetail.citizenId === 'object' && selectedSosDetail.citizenId?.email && (
                      <span className="profile-sub-item">
                        {selectedSosDetail.citizenId.email}
                      </span>
                    )}
                    {typeof selectedSosDetail.citizenId === 'object' && selectedSosDetail.citizenId?.address && (
                      <span className="profile-sub-item">
                        Thường trú: {selectedSosDetail.citizenId.address}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Lưới thông tin số điện thoại & liên lạc đầy đủ */}
              <div className="sos-detail-grid-2">
                {/* SĐT tài khoản người gửi */}
                <div className="sos-info-box">
                  <span className="info-label">SĐT tài khoản người gửi</span>
                  <span className="info-value">
                    {typeof selectedSosDetail.citizenId === 'object' && selectedSosDetail.citizenId?.phone ? (
                      <span className="phone-static">
                        <Phone size={13} />
                        <span>{selectedSosDetail.citizenId.phone}</span>
                      </span>
                    ) : (
                      <span className="text-muted" style={{ fontSize: 12, color: 'var(--dm-text-muted)' }}>Chưa cập nhật SĐT</span>
                    )}
                  </span>
                </div>

                {/* SĐT liên hệ khẩn cấp tại hiện trường */}
                <div className="sos-info-box highlight-phone">
                  <span className="info-label">SĐT khẩn cấp (Hiện trường)</span>
                  <span className="info-value">
                    {selectedSosDetail.contactPhone ? (
                      <span className="phone-static">
                        <Phone size={13} />
                        <span>{selectedSosDetail.contactPhone}</span>
                      </span>
                    ) : (
                      <span className="text-muted" style={{ fontSize: 12, color: 'var(--dm-text-muted)' }}>Dùng SĐT tài khoản người gửi</span>
                    )}
                  </span>
                </div>

                {/* SĐT dự phòng hoặc người thân */}
                {selectedSosDetail.secondaryPhone && (
                  <div className="sos-info-box relative-phone" style={{ gridColumn: 'span 2' }}>
                    <span className="info-label" style={{ color: 'var(--dm-green-text)', fontWeight: 800 }}>SĐT dự phòng hoặc người thân</span>
                    <span className="info-value">
                      <a href={`tel:${selectedSosDetail.secondaryPhone}`} className="phone-clickable" style={{ color: 'var(--dm-green-text)' }}>
                        <PhoneCall size={14} />
                        <strong style={{ fontSize: 13.5 }}>{selectedSosDetail.secondaryPhone}</strong>
                        <span className="badge-call" style={{ backgroundColor: '#16a34a' }}>Gọi số phụ</span>
                      </a>
                    </span>
                  </div>
                )}

                {/* Số lượng nạn nhân mắc kẹt */}
                <div className="sos-info-box">
                  <span className="info-label">Số nạn nhân mắc kẹt</span>
                  <span className="info-value" style={{ fontSize: 12 }}>
                    {selectedSosDetail.people} người
                  </span>
                </div>

                {/* Người thân trong hồ sơ cá nhân */}
                {typeof selectedSosDetail.citizenId === 'object' && (selectedSosDetail.citizenId as any)?.citizenProfile?.emergencyContact?.phone ? (
                  <div className="sos-info-box relative-phone">
                    <span className="info-label" style={{ color: 'var(--dm-green-text)' }}>Người thân trong hồ sơ cá nhân</span>
                    <span className="info-value">
                      <a
                        href={`tel:${(selectedSosDetail.citizenId as any).citizenProfile.emergencyContact.phone}`}
                        className="phone-clickable"
                        style={{ color: 'var(--dm-green-text)' }}
                      >
                        <Phone size={12} />
                        <span>
                          {(selectedSosDetail.citizenId as any).citizenProfile.emergencyContact.name || 'Người thân'} (
                          {(selectedSosDetail.citizenId as any).citizenProfile.emergencyContact.relation || 'Liên hệ'}
                          ): {(selectedSosDetail.citizenId as any).citizenProfile.emergencyContact.phone}
                        </span>
                      </a>
                    </span>
                  </div>
                ) : (
                  <div className="sos-info-box">
                    <span className="info-label">Phương thức nhận tin</span>
                    <span className="info-value" style={{ fontSize: 12 }}>Ứng dụng di động (Cứu nạn 1-chạm)</span>
                  </div>
                )}
              </div>

              {/* Nhóm đối tượng ưu tiên đặc biệt */}
              {selectedSosDetail.priorityGroups && selectedSosDetail.priorityGroups.length > 0 && (
                <div className="sos-priority-groups-wrap">
                  <span className="priority-groups-label" style={{ color: 'var(--dm-text-strong)' }}>
                    Đối tượng cần ưu tiên đặc biệt:
                  </span>
                  <div className="priority-chips">
                    {selectedSosDetail.priorityGroups.map((grp, idx) => (
                      <span key={idx} className="priority-chip-item" style={{ color: 'var(--dm-text-strong)' }}>
                        {formatPriorityGroupLabel(grp)}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* BLOCK 5: ĐỊA ĐIỂM & TỌA ĐỘ VỆ TINH (GPS) */}
            <div className="sos-panel-card">
              <div className="sos-panel-card-title">
                <MapPin size={15} color="#0284c7" />
                <span>ĐỊA ĐIỂM &amp; TỌA ĐỘ VỆ TINH (GPS)</span>
              </div>

              <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--dm-text-strong)', lineHeight: 1.4 }}>
                {selectedSosDetail.address}
              </div>
              {selectedSosDetail.location?.coordinates && (
                <div style={{ fontSize: 11, color: 'var(--dm-text-muted)', marginTop: 3 }}>
                  Tọa độ GPS: [{selectedSosDetail.location.coordinates[1]?.toFixed(6)}, {selectedSosDetail.location.coordinates[0]?.toFixed(6)}]
                </div>
              )}
            </div>

            {/* BLOCK 6: TÌNH HUỐNG KHẨN CẤP & MÔ TẢ TỪ NGƯỜI DÂN */}
            <div className="sos-panel-card">
              <div className="sos-panel-card-title">
                <AlertTriangle size={15} color="#dc2626" />
                <span>TÌNH HUỐNG KHẨN CẤP &amp; DIỄN BIẾN</span>
              </div>

              <div className="sos-detail-grid-2" style={{ marginBottom: 8 }}>
                <div className="sos-info-box">
                  <span className="info-label">Loại tình huống</span>
                  <span className="info-value emergency-type-badge">
                    {EMERGENCY_TYPE_LABELS[selectedSosDetail.emergencyType] || selectedSosDetail.emergencyType}
                  </span>
                </div>
                <div className="sos-info-box">
                  <span className="info-label">Thời điểm phát SOS</span>
                  <span className="info-value" style={{ fontSize: 12 }}>
                    {new Date(selectedSosDetail.createdAt).toLocaleString('vi-VN')} ({formatTimeAgo(selectedSosDetail.createdAt)})
                  </span>
                </div>
              </div>

              {selectedSosDetail.description && (
                <div style={{ padding: '8px 12px', background: 'var(--dm-surface-subtle)', border: '1px solid var(--dm-border)', borderRadius: 8, fontSize: 12, fontStyle: 'italic', color: 'var(--dm-text-secondary)', lineHeight: 1.5 }}>
                  "{selectedSosDetail.description.replace(/⚡\s*/g, '').trim()}"
                </div>
              )}
            </div>

            {(() => {
              const rawCitizenPhotos: string[] = Array.isArray(selectedSosDetail.images) && selectedSosDetail.images.length > 0
                ? selectedSosDetail.images
                : selectedSosDetail.imageUrl
                  ? [selectedSosDetail.imageUrl]
                  : [];

              const rescueTeamPhotos: string[] = Array.from(
                new Set<string>(
                  Array.isArray(selectedSosDetail.assignment?.proofImages)
                    ? selectedSosDetail.assignment.proofImages.filter(Boolean)
                    : []
                )
              );
              const handoffTeamPhotos: string[] = Array.from(
                new Set<string>(
                  Array.isArray(selectedSosDetail.shoreHandoffAssignment?.proofImages)
                    ? selectedSosDetail.shoreHandoffAssignment.proofImages.filter(Boolean)
                    : []
                )
              );
              const sosLevelProofPhotos: string[] = Array.from(
                new Set<string>(
                  Array.isArray((selectedSosDetail as any).proofImages)
                    ? (selectedSosDetail as any).proofImages.filter(Boolean)
                    : []
                )
              );
              const extraSosProofPhotos = sosLevelProofPhotos.filter(
                (url) => !rescueTeamPhotos.includes(url) && !handoffTeamPhotos.includes(url)
              );

              const hasShoreHandoffTeam = Boolean(
                selectedSosDetail.shoreHandoffAssignment ||
                (selectedSosDetail.shoreHandoff &&
                  ['ASSIGNED', 'COMPLETED'].includes(String(selectedSosDetail.shoreHandoff.status || '').toUpperCase())) ||
                selectedSosDetail.shoreHandoff?.assignedVehiclePlate ||
                selectedSosDetail.shoreHandoff?.assignedVehicleName
              );

              const primarySectionPhotos = [
                ...new Set([...rescueTeamPhotos, ...extraSosProofPhotos]),
              ];
              const combinedSectionPhotos = hasShoreHandoffTeam
                ? [...primarySectionPhotos, ...handoffTeamPhotos]
                : [...new Set([...primarySectionPhotos, ...handoffTeamPhotos])];

              const teamProofPhotos: string[] = [
                ...new Set([
                  ...rescueTeamPhotos,
                  ...handoffTeamPhotos,
                  ...sosLevelProofPhotos,
                ]),
              ].filter(Boolean);

              const rescueTeamLabel =
                selectedSosDetail.assignment?.rescueTeamId?.name || 'Đội đi cứu trực tiếp';
              const handoffVehiclePlate =
                selectedSosDetail.shoreHandoffAssignment?.vehicleId?.plateNumber ||
                selectedSosDetail.shoreHandoff?.assignedVehiclePlate ||
                '';
              const handoffTeamLabel =
                selectedSosDetail.shoreHandoff?.assignedRoadTeamName ||
                selectedSosDetail.shoreHandoffAssignment?.rescueTeamId?.name ||
                'Đội xe tiếp vận / cứu thương';

              // Tách bạch: ảnh người dân gửi lúc tạo SOS không bị trùng với ảnh nghiệm thu của đội cứu hộ
              const citizenPhotos = rawCitizenPhotos.filter((url) => !teamProofPhotos.includes(url));

              return (
                <>
                  {/* BLOCK 7A: HÌNH ẢNH DO NGƯỜI DÂN GỬI LÚC BÁO SOS */}
                  <div
                    className="sos-panel-card"
                    style={{
                      background: citizenPhotos.length > 0 ? 'var(--dm-green-bg)' : 'var(--dm-surface-subtle)',
                      borderColor: citizenPhotos.length > 0 ? 'var(--dm-green-border)' : 'var(--dm-border)',
                    }}
                  >
                    <div className="sos-panel-card-title" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <Camera size={16} color={citizenPhotos.length > 0 ? '#16a34a' : '#64748b'} />
                        <span style={{ color: citizenPhotos.length > 0 ? 'var(--dm-green-text)' : 'var(--dm-text-secondary)', fontWeight: 800 }}>
                          ẢNH NGƯỜI DÂN GỬI (LÚC BÁO SOS)
                        </span>
                      </div>
                      {citizenPhotos.length > 0 && (
                        <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--dm-green-text)', background: 'var(--dm-green-bg)', padding: '1px 7px', borderRadius: 10, border: '1px solid var(--dm-green-border)' }}>
                          {citizenPhotos.length} ảnh
                        </span>
                      )}
                    </div>

                    {citizenPhotos.length > 0 ? (
                      <div style={{ display: 'flex', gap: 8, overflowX: 'auto', paddingBottom: 4 }}>
                        {citizenPhotos.map((imgUrl, i) => (
                          <div
                            key={i}
                            style={{
                              width: 84,
                              height: 64,
                              borderRadius: 8,
                              overflow: 'hidden',
                              border: '1.5px solid var(--dm-green-border)',
                              cursor: 'pointer',
                              flexShrink: 0,
                              position: 'relative',
                              boxShadow: '0 1px 3px rgba(0,0,0,0.06)',
                            }}
                            onClick={() =>
                              setPreviewPhotos({
                                images: citizenPhotos,
                                activeIndex: i,
                                title: `Ảnh người dân gửi (${selectedSosDetail.sosCode})`,
                              })
                            }
                            title="Bấm để xem ảnh phóng to"
                          >
                            <img src={imgUrl} alt={`Ảnh người dân gửi ${i + 1}`} referrerPolicy="no-referrer" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div style={{ display: 'flex', alignItems: 'center', color: 'var(--dm-text-muted)', fontSize: 12, padding: '4px 0' }}>
                        <span>Người dân không đính kèm hình ảnh khi phát tín hiệu SOS</span>
                      </div>
                    )}
                  </div>

                  {/* BLOCK 7B: HÌNH ẢNH DO ĐỘI CỨU HỘ & XE TIẾP VẬN CHỤP KHI HOÀN THÀNH NHIỆM VỤ */}
                  <div
                    className="sos-panel-card"
                    style={{
                      background: teamProofPhotos.length > 0 ? 'var(--dm-green-bg)' : 'var(--dm-surface-subtle)',
                      borderColor: teamProofPhotos.length > 0 ? 'var(--dm-green-border)' : 'var(--dm-border)',
                    }}
                  >
                    <div className="sos-panel-card-title" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <ShieldCheck size={16} color={teamProofPhotos.length > 0 ? '#16a34a' : '#64748b'} />
                        <span style={{ color: teamProofPhotos.length > 0 ? 'var(--dm-green-text)' : 'var(--dm-text-secondary)', fontWeight: 800 }}>
                          ẢNH ĐỘI CỨU HỘ CHỤP (HOÀN THÀNH NHIỆM VỤ)
                        </span>
                      </div>
                      {teamProofPhotos.length > 0 && (
                        <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--dm-green-text)', background: 'var(--dm-green-bg)', padding: '1px 7px', borderRadius: 10, border: '1px solid var(--dm-green-border)' }}>
                          {teamProofPhotos.length} ảnh nghiệm thu
                        </span>
                      )}
                    </div>

                    {hasShoreHandoffTeam ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                        {/* Nhóm ảnh 1: Đội đi cứu */}
                        <div>
                          <div style={{ fontSize: 11.5, fontWeight: 800, color: 'var(--dm-green-text)', marginBottom: 5 }}>
                            Đội đi cứu: {rescueTeamLabel} ({primarySectionPhotos.length} ảnh)
                          </div>
                          {primarySectionPhotos.length > 0 ? (
                            <div style={{ display: 'flex', gap: 8, overflowX: 'auto', paddingBottom: 2 }}>
                              {primarySectionPhotos.map((imgUrl, i) => (
                                <div
                                  key={`rescue-${i}`}
                                  style={{
                                    width: 84,
                                    height: 64,
                                    borderRadius: 8,
                                    overflow: 'hidden',
                                    border: '1.5px solid var(--dm-green-border)',
                                    cursor: 'pointer',
                                    flexShrink: 0,
                                    position: 'relative',
                                    boxShadow: '0 1px 3px rgba(0,0,0,0.06)',
                                  }}
                                  onClick={() =>
                                    setPreviewPhotos({
                                      images: combinedSectionPhotos,
                                      activeIndex: i,
                                      title: `Ảnh nghiệm thu (${selectedSosDetail.sosCode})`,
                                    })
                                  }
                                  title="Bấm để phóng to ảnh đội đi cứu"
                                >
                                  <img src={imgUrl} alt={`Ảnh đội cứu ${i + 1}`} referrerPolicy="no-referrer" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                </div>
                              ))}
                            </div>
                          ) : (
                            <div style={{ fontSize: 11.5, color: 'var(--dm-text-muted)' }}>
                              {selectedSosDetail.assignment?.status === 'COMPLETED'
                                ? 'Đội đi cứu chưa tải ảnh nghiệm thu'
                                : 'Chờ đội đi cứu hoàn tất & tải ảnh nghiệm thu'}
                            </div>
                          )}
                        </div>

                        {/* Nhóm ảnh 2: Đội xe cứu thương / tiếp vận */}
                        <div style={{ borderTop: '1px dashed var(--dm-green-border)', paddingTop: 8 }}>
                          <div style={{ fontSize: 11.5, fontWeight: 800, color: 'var(--dm-blue-text)', marginBottom: 5 }}>
                            Đội xe tiếp vận: {handoffTeamLabel}
                            {handoffVehiclePlate ? ` (${handoffVehiclePlate})` : ''} ({handoffTeamPhotos.length} ảnh)
                          </div>
                          {handoffTeamPhotos.length > 0 ? (
                            <div style={{ display: 'flex', gap: 8, overflowX: 'auto', paddingBottom: 2 }}>
                              {handoffTeamPhotos.map((imgUrl, i) => (
                                <div
                                  key={`handoff-${i}`}
                                  style={{
                                    width: 84,
                                    height: 64,
                                    borderRadius: 8,
                                    overflow: 'hidden',
                                    border: '1.5px solid var(--dm-blue-border)',
                                    cursor: 'pointer',
                                    flexShrink: 0,
                                    position: 'relative',
                                    boxShadow: '0 1px 3px rgba(0,0,0,0.06)',
                                  }}
                                  onClick={() =>
                                    setPreviewPhotos({
                                      images: combinedSectionPhotos,
                                      activeIndex: primarySectionPhotos.length + i,
                                      title: `Ảnh nghiệm thu (${selectedSosDetail.sosCode})`,
                                    })
                                  }
                                  title="Bấm để phóng to ảnh đội xe tiếp vận"
                                >
                                  <img src={imgUrl} alt={`Ảnh đội xe ${i + 1}`} referrerPolicy="no-referrer" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                </div>
                              ))}
                            </div>
                          ) : (
                            <div style={{ fontSize: 11.5, color: 'var(--dm-text-muted)' }}>
                              {selectedSosDetail.shoreHandoff?.status === 'COMPLETED' ||
                                selectedSosDetail.shoreHandoffAssignment?.status === 'COMPLETED'
                                ? 'Đội xe tiếp vận chưa tải ảnh nghiệm thu'
                                : 'Chờ đội xe tiếp vận hoàn tất & tải ảnh nghiệm thu'}
                            </div>
                          )}
                        </div>

                        {(selectedSosDetail.assignment?.actualRecipient ||
                          selectedSosDetail.shoreHandoffAssignment?.actualRecipient ||
                          (selectedSosDetail as any).actualRecipient) && (
                            <div style={{ fontSize: 11.5, color: 'var(--dm-green-text)', fontWeight: 600 }}>
                              ✓ Người tiếp nhận:{' '}
                              <strong>
                                {selectedSosDetail.assignment?.actualRecipient ||
                                  selectedSosDetail.shoreHandoffAssignment?.actualRecipient ||
                                  (selectedSosDetail as any).actualRecipient}
                              </strong>
                            </div>
                          )}
                      </div>
                    ) : teamProofPhotos.length > 0 ? (
                      <>
                        <div style={{ display: 'flex', gap: 8, overflowX: 'auto', paddingBottom: 4 }}>
                          {teamProofPhotos.map((imgUrl, i) => (
                            <div
                              key={i}
                              style={{
                                width: 84,
                                height: 64,
                                borderRadius: 8,
                                overflow: 'hidden',
                                border: '1.5px solid var(--dm-green-border)',
                                cursor: 'pointer',
                                flexShrink: 0,
                                position: 'relative',
                                boxShadow: '0 1px 3px rgba(0,0,0,0.06)',
                              }}
                              onClick={() =>
                                setPreviewPhotos({
                                  images: teamProofPhotos,
                                  activeIndex: i,
                                  title: `Ảnh nghiệm thu cứu hộ (${selectedSosDetail.sosCode})`,
                                })
                              }
                              title="Bấm để phóng to ảnh nghiệm thu hoàn tất"
                            >
                              <img src={imgUrl} alt={`Ảnh đội cứu hộ ${i + 1}`} referrerPolicy="no-referrer" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                            </div>
                          ))}
                        </div>
                        {(selectedSosDetail.assignment?.actualRecipient || (selectedSosDetail as any).actualRecipient) && (
                          <div style={{ fontSize: 11.5, color: 'var(--dm-green-text)', marginTop: 4, fontWeight: 600 }}>
                            ✓ Người tiếp nhận: <strong>{selectedSosDetail.assignment?.actualRecipient || (selectedSosDetail as any).actualRecipient}</strong>
                          </div>
                        )}
                      </>
                    ) : (
                      <div style={{ display: 'flex', alignItems: 'center', color: 'var(--dm-text-muted)', fontSize: 12, padding: '4px 0' }}>
                        <span>
                          {getEffectiveStatus(selectedSosDetail) === 'COMPLETED'
                            ? 'Đội cứu hộ chưa tải ảnh nghiệm thu bàn giao'
                            : 'Chờ đội cứu hộ chụp và tải lên khi hoàn tất nhiệm vụ'}
                        </span>
                      </div>
                    )}
                  </div>
                </>
              );
            })()}

            {/* PHẢN HỒI TỪ NGƯỜI DÂN SAU CỨU HỘ */}
            {(selectedSosDetail as any).citizenFeedback?.submittedAt && (() => {
              const fb = (selectedSosDetail as any).citizenFeedback;
              const isNeg = fb.sentiment === 'NEEDS_IMPROVEMENT';
              const isNeutral = fb.sentiment === 'NEUTRAL';
              const sentimentLabel = isNeg
                ? 'Cần cải thiện'
                : isNeutral
                  ? 'Bình thường'
                  : 'Hài lòng';
              const pillBg = isNeg ? '#fef2f2' : isNeutral ? '#fffbeb' : '#eff6ff';
              const pillColor = isNeg ? '#dc2626' : isNeutral ? '#d97706' : '#1d4ed8';
              const pillBorder = isNeg ? '#fecaca' : isNeutral ? '#fde68a' : '#bfdbfe';
              return (
                <div className="sos-panel-card">
                  <div
                    className="sos-panel-card-title"
                    style={{ justifyContent: 'space-between', width: '100%', marginBottom: 8 }}
                  >
                    <span>PHẢN HỒI TỪ NGƯỜI DÂN</span>
                    <span
                      style={{
                        fontSize: 11.5,
                        fontWeight: 700,
                        padding: '2px 10px',
                        borderRadius: 999,
                        background: pillBg,
                        color: pillColor,
                        border: `1px solid ${pillBorder}`,
                        textTransform: 'none',
                      }}
                    >
                      {sentimentLabel}
                    </span>
                  </div>
                  {Array.isArray(fb.tags) && fb.tags.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: fb.comment ? 8 : 0 }}>
                      {fb.tags.map((tag: string, idx: number) => (
                        <span
                          key={idx}
                          style={{
                            fontSize: 11.5,
                            fontWeight: 600,
                            padding: '3px 8px',
                            borderRadius: 999,
                            background: 'var(--dm-surface-subtle)',
                            color: 'var(--dm-text-secondary)',
                            border: '1px solid var(--dm-border)',
                          }}
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}
                  {fb.comment && (
                    <div
                      style={{
                        fontSize: 12.5,
                        color: 'var(--dm-text-secondary)',
                        fontStyle: 'italic',
                        lineHeight: 1.5,
                        background: 'var(--dm-surface-subtle)',
                        padding: '8px 10px',
                        borderRadius: 8,
                        border: '1px solid var(--dm-border)',
                      }}
                    >
                      "{fb.comment}"
                    </div>
                  )}
                </div>
              );
            })()}


            {/* ĐIỂM HẸN XE ĐÓN BỜ TIẾP VẬN (ĐƯỢC CHUYỂN XUỐNG DƯỚI CÙNG VỚI TONE MÀU NHẸ NHÀNG, KHÔNG CHÓI) */}
            {selectedSosDetail.shoreHandoff &&
              !['NONE', 'CANCELLED'].includes(String(selectedSosDetail.shoreHandoff.status || '').toUpperCase()) && (
                <div
                  className="sos-panel-card"
                  style={{
                    background: 'var(--dm-surface-subtle)',
                    borderColor: 'var(--dm-border)',
                    borderStyle: 'solid',
                  }}
                >
                  <div className="sos-panel-card-title" style={{ color: 'var(--dm-text-secondary)', marginBottom: 6 }}>
                    <span>ĐIỂM HẸN XE ĐÓN BỜ TIẾP VẬN</span>
                  </div>
                  {(() => {
                    const landing = selectedSosDetail.shoreHandoff.landingPoint;
                    const name = (landing?.name || '').trim();
                    const address = (landing?.address || '').trim();
                    const isDuplicate = !address || name.toLowerCase() === address.toLowerCase();

                    return (
                      <>
                        <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--dm-text-strong)' }}>
                          {name || address || 'Điểm đón ven bờ'}
                        </div>
                        {!isDuplicate && (
                          <div style={{ fontSize: 11.5, color: 'var(--dm-text-muted)', marginTop: 2 }}>
                            {address}
                          </div>
                        )}
                      </>
                    );
                  })()}
                  {(() => {
                    const handoff = selectedSosDetail.shoreHandoff;
                    const hasVehicleAssigned =
                      handoff.status === 'ASSIGNED' ||
                      handoff.status === 'COMPLETED' ||
                      Boolean(handoff.assignedVehiclePlate || handoff.assignedVehicleId || handoff.assignedVehicleName);
                    const handoffMeta = getShoreHandoffVehicleStatusMeta(
                      handoff.status,
                      selectedSosDetail.shoreHandoffAssignment?.status
                    );
                    const hasDetailInfo = Boolean(
                      handoff.assignedVehiclePlate ||
                      handoff.assignedVehicleName ||
                      handoff.assignedRoadTeamName ||
                      handoff.assignedDriverName
                    );

                    return (
                      <>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            flexWrap: 'wrap',
                            marginTop: 8,
                            background: 'var(--dm-surface)',
                            padding: '7px 10px',
                            borderRadius: 6,
                            border: '1px solid var(--dm-border)',
                          }}
                        >
                          <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--dm-text-secondary)' }}>
                            {handoff.vehicleTypeNeeded === 'AMBULANCE' ? '🚑 Xe Cứu Thương 115' : '🚒 Xe Tải Cứu Hộ'}{' '}
                            ({handoff.peopleCount} người)
                          </span>
                          {hasVehicleAssigned ? (
                            <span
                              style={{
                                fontSize: 10.5,
                                fontWeight: 800,
                                color: handoffMeta.color,
                                background: handoffMeta.bg,
                                border: `1px solid ${handoffMeta.borderColor}`,
                                padding: '2px 8px',
                                borderRadius: 4,
                              }}
                            >
                              {handoffMeta.label} (
                              {handoff.assignedVehiclePlate || handoff.assignedVehicleName || 'Đã phân bổ'})
                            </span>
                          ) : (
                            <span
                              style={{
                                fontSize: 10.5,
                                fontWeight: 700,
                                color: 'var(--dm-text-muted)',
                                background: 'var(--dm-surface-muted)',
                                border: '1px solid var(--dm-border)',
                                padding: '2px 8px',
                                borderRadius: 4,
                              }}
                            >
                              ⏳ Chờ xe đón
                            </span>
                          )}
                        </div>

                        {hasVehicleAssigned && hasDetailInfo && (
                          <div
                            style={{
                              marginTop: 6,
                              background: 'var(--dm-surface)',
                              padding: '7px 10px',
                              borderRadius: 6,
                              border: '1px solid var(--dm-green-border)',
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 3,
                              fontSize: 11.5,
                              color: 'var(--dm-text-secondary)',
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <strong style={{ color: 'var(--dm-text-strong)' }}>
                                {handoff.assignedVehicleName ||
                                  (handoff.vehicleTypeNeeded === 'AMBULANCE' ? 'Xe Cứu Thương 115' : 'Xe Tải Cứu Hộ')}
                              </strong>
                              {handoff.assignedVehiclePlate && (
                                <span
                                  style={{
                                    fontSize: 10.5,
                                    fontWeight: 800,
                                    fontFamily: 'monospace',
                                    padding: '1px 6px',
                                    borderRadius: 4,
                                    background: 'var(--dm-surface-muted)',
                                    border: '1px solid var(--dm-border-strong)',
                                    color: 'var(--dm-text-strong)',
                                  }}
                                >
                                  {handoff.assignedVehiclePlate}
                                </span>
                              )}
                            </div>
                            {handoff.assignedRoadTeamName && (
                              <div style={{ fontSize: 11, color: 'var(--dm-text-secondary)' }}>
                                Đội tiếp ứng: <strong style={{ color: 'var(--dm-text-body)' }}>{handoff.assignedRoadTeamName}</strong>
                              </div>
                            )}
                            {handoff.assignedDriverName && (
                              <div style={{ fontSize: 11, color: 'var(--dm-text-muted)' }}>
                                Phụ trách / Tài xế: <strong style={{ color: 'var(--dm-text-secondary)' }}>{handoff.assignedDriverName}</strong>
                                {handoff.assignedDriverPhone ? ` (${handoff.assignedDriverPhone})` : ''}
                              </div>
                            )}
                          </div>
                        )}
                      </>
                    );
                  })()}
                </div>
              )}
          </div>
        )}
      </DetailSheet>

      {/* Modal tiếp nhận hotline lưu vào MongoDB */}
      {showHotlineModal && (
        <div data-modal-layer="confirm" style={{
          position: 'fixed',
          inset: 0,
          backgroundColor: 'rgba(0,0,0,0.6)',
          backdropFilter: 'blur(4px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 10000,
          padding: '20px'
        }}>
          <div className="sos-modal-card" style={{
            borderRadius: '12px',
            padding: '24px',
            maxWidth: '520px',
            width: '100%'
          }}>
            <h3 className="sos-modal-title" style={{ margin: '0 0 16px', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <PhoneCall size={20} color="#ef4444" />
              <span>Tiếp nhận cuộc gọi Hotline &amp; Lưu trực tiếp vào Database</span>
            </h3>
            <form onSubmit={handleHotlineSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div>
                <label className="sos-form-label" style={{ fontSize: '12px', display: 'block', marginBottom: '4px' }}>Họ tên người dân:</label>
                <input
                  type="text"
                  required
                  className="sos-form-input"
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px' }}
                  value={hotlineForm.name}
                  onChange={(e) => setHotlineForm({ ...hotlineForm, name: e.target.value })}
                  placeholder="Nguyễn Văn A"
                />
              </div>
              <div>
                <label className="sos-form-label" style={{ fontSize: '12px', display: 'block', marginBottom: '4px' }}>Số điện thoại:</label>
                <input
                  type="text"
                  required
                  className="sos-form-input"
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px' }}
                  value={hotlineForm.phone}
                  onChange={(e) => setHotlineForm({ ...hotlineForm, phone: e.target.value })}
                  placeholder="09xx xxx xxx"
                />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div>
                  <label className="sos-form-label" style={{ fontSize: '12px', display: 'block', marginBottom: '4px' }}>Số người cần cứu:</label>
                  <input
                    type="number"
                    min="1"
                    required
                    className="sos-form-input"
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px' }}
                    value={hotlineForm.people}
                    onChange={(e) => setHotlineForm({ ...hotlineForm, people: e.target.value })}
                  />
                </div>
                <div>
                  <label className="sos-form-label" style={{ fontSize: '12px', display: 'block', marginBottom: '4px' }}>Mức độ khẩn cấp:</label>
                  <select
                    className="sos-form-select"
                    style={{ width: '100%', padding: '8px 12px', borderRadius: '6px' }}
                    value={hotlineForm.priority}
                    onChange={(e) => setHotlineForm({ ...hotlineForm, priority: e.target.value })}
                  >
                    <option value="CRITICAL">🔴 Cực kỳ khẩn cấp</option>
                    <option value="HIGH">🟠 Khẩn cấp</option>
                    <option value="MEDIUM">🟡 Trung bình</option>
                    <option value="LOW">🟢 Thấp</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="sos-form-label" style={{ fontSize: '12px', display: 'block', marginBottom: '4px' }}>Khu vực hành chính:</label>
                <SearchableSelect
                  className="sos-form-select"
                  ariaLabel="Chọn khu vực hành chính"
                  searchPlaceholder="Tìm nhanh khu vực hành chính..."
                  triggerStyle={{ width: '100%', padding: '8px 12px', borderRadius: '6px' }}
                  value={hotlineForm.areaId}
                  onChange={(val) => setHotlineForm({ ...hotlineForm, areaId: val })}
                  options={areas.map((a) => ({
                    value: a._id,
                    label: `${a.name}${a.code ? ` (${a.code})` : ''}`,
                    badgeText: a.code || undefined,
                    keywords: `${a.name} ${a.code || ''}`,
                  }))}
                />
              </div>
              <div>
                <label className="sos-form-label" style={{ fontSize: '12px', display: 'block', marginBottom: '4px' }}>Địa chỉ hiện tại:</label>
                <input
                  type="text"
                  required
                  className="sos-form-input"
                  style={{ width: '100%', padding: '8px 12px', borderRadius: '6px' }}
                  value={hotlineForm.address}
                  onChange={(e) => setHotlineForm({ ...hotlineForm, address: e.target.value })}
                  placeholder="Số nhà, đường, khu vực ngập"
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '12px' }}>
                <button
                  type="button"
                  className="sos-btn sos-btn--outline sos-btn--md"
                  onClick={() => setShowHotlineModal(false)}
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  className="sos-btn sos-btn--danger sos-btn--md"
                  disabled={loading}
                >
                  {loading ? 'Đang lưu vào DB...' : 'Lưu Vào Database'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Popup xác nhận hành động nguy hiểm (Đồng bộ 100% phong cách Mobile App) */}
      {confirmDialog?.isOpen && (
        <div
          data-modal-layer="confirm"
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(15, 23, 42, 0.65)',
            backdropFilter: 'blur(5px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 10000,
            padding: '20px',
          }}
          onClick={() => {
            if (!confirmDialog.isSubmitting) setConfirmDialog(null);
          }}
        >
          <div
            style={{
              backgroundColor: 'var(--dm-surface)',
              borderRadius: '24px',
              padding: '24px 22px',
              maxWidth: '340px',
              width: '100%',
              boxShadow: '0 20px 40px rgba(0, 0, 0, 0.22)',
              border: '1.5px solid var(--dm-border)',
              textAlign: 'center',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Icon vòng đỏ chấm than chuẩn phong cách Mobile App */}
            <div
              style={{
                width: '64px',
                height: '64px',
                borderRadius: '32px',
                backgroundColor: 'var(--dm-red-bg)',
                border: '2px solid var(--dm-red-border)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                margin: '0 auto 16px',
              }}
            >
              <div
                style={{
                  width: '32px',
                  height: '32px',
                  borderRadius: '16px',
                  backgroundColor: '#DC2626',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: '#FFFFFF',
                  fontSize: '20px',
                  fontWeight: '800',
                  lineHeight: 1,
                  boxShadow: '0 2px 6px rgba(220, 38, 38, 0.3)',
                }}
              >
                !
              </div>
            </div>

            {/* Tiêu đề Modal */}
            <h3
              style={{
                fontSize: '18px',
                fontWeight: '800',
                color: 'var(--dm-text-strong)',
                textAlign: 'center',
                marginBottom: '8px',
                lineHeight: 1.3,
              }}
            >
              {confirmDialog.title}
            </h3>

            {/* Mô tả chi tiết ngắn gọn */}
            <p
              style={{
                fontSize: '14px',
                color: 'var(--dm-text-secondary)',
                textAlign: 'center',
                lineHeight: '21px',
                marginBottom: '22px',
                padding: '0 4px',
              }}
            >
              {confirmDialog.description}
            </p>

            {/* Hàng nút bấm chuẩn tỉ lệ App: [Hủy] [Xóa] */}
            <div
              style={{
                display: 'flex',
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '10px',
                width: '100%',
              }}
            >
              <button
                type="button"
                className="sos-btn sos-btn--outline sos-btn--lg"
                style={{ flex: 1, justifyContent: 'center' }}
                disabled={confirmDialog.isSubmitting}
                onClick={() => setConfirmDialog(null)}
              >
                {confirmDialog.cancelText || 'Hủy'}
              </button>

              <button
                type="button"
                className="sos-btn sos-btn--danger sos-btn--lg"
                style={{ flex: 1.15, justifyContent: 'center' }}
                disabled={confirmDialog.isSubmitting}
                onClick={() => confirmDialog.onConfirm()}
              >
                {confirmDialog.isSubmitting ? (
                  <>
                    <Loader2 size={16} style={{ animation: 'spin 1s linear infinite' }} />
                    <span>Đang xóa...</span>
                  </>
                ) : (
                  <span>{confirmDialog.confirmText || 'Xóa'}</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ============================================================
          MODAL PHÓNG TO ẢNH HIỆN TRƯỜNG & NGHIỆM THU (HỖ TRỢ NHIỀU ẢNH)
          (Được đặt ở cuối DOM với z-index 20000 để phủ lên toàn bộ màn hình, bao gồm cả side-panel bên phải)
          ============================================================ */}
      {previewPhotos && previewPhotos.images.length > 0 && (
        <div
          className="executive-photo-lightbox-backdrop"
          onClick={() => setPreviewPhotos(null)}
        >
          <div className="executive-photo-lightbox-modal" onClick={(e) => e.stopPropagation()}>
            <div className="executive-photo-lightbox-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <Camera size={16} color="#0284C7" />
                <strong style={{ letterSpacing: 0.3 }}>ẢNH HIỆN TRƯỜNG &amp; NGHIỆM THU CỨU NẠN</strong>
                <span className="executive-photo-lightbox-count">
                  ({previewPhotos.activeIndex + 1}/{previewPhotos.images.length})
                </span>
                {previewPhotos.title && (
                  <span className="executive-photo-lightbox-subtitle">• {previewPhotos.title}</span>
                )}
              </div>
              <button
                type="button"
                className="executive-photo-lightbox-close"
                onClick={() => setPreviewPhotos(null)}
                title="Đóng (Esc)"
              >
                <X size={18} />
              </button>
            </div>
            <div className="executive-photo-lightbox-body">
              <img
                src={previewPhotos.images[previewPhotos.activeIndex]}
                alt={`Hiện trường cứu nạn ${previewPhotos.activeIndex + 1}`}
                referrerPolicy="no-referrer"
              />
              {previewPhotos.images.length > 1 && (
                <>
                  <button
                    type="button"
                    className="executive-photo-lightbox-nav prev"
                    onClick={() =>
                      setPreviewPhotos((prev) =>
                        prev
                          ? {
                            ...prev,
                            activeIndex: (prev.activeIndex - 1 + prev.images.length) % prev.images.length,
                          }
                          : null
                      )
                    }
                    title="Ảnh trước (←)"
                  >
                    <ChevronLeft size={22} />
                  </button>
                  <button
                    type="button"
                    className="executive-photo-lightbox-nav next"
                    onClick={() =>
                      setPreviewPhotos((prev) =>
                        prev
                          ? {
                            ...prev,
                            activeIndex: (prev.activeIndex + 1) % prev.images.length,
                          }
                          : null
                      )
                    }
                    title="Ảnh tiếp theo (→)"
                  >
                    <ChevronRight size={22} />
                  </button>
                </>
              )}
            </div>
            {previewPhotos.images.length > 1 && (
              <div className="executive-photo-lightbox-thumbs">
                {previewPhotos.images.map((imgUrl, idx) => (
                  <button
                    key={idx}
                    type="button"
                    className={`executive-photo-lightbox-thumb ${idx === previewPhotos.activeIndex ? 'active' : ''}`}
                    onClick={() =>
                      setPreviewPhotos((prev) => (prev ? { ...prev, activeIndex: idx } : null))
                    }
                    title={`Xem ảnh ${idx + 1}`}
                  >
                    <img src={imgUrl} alt={`Ảnh thu nhỏ ${idx + 1}`} referrerPolicy="no-referrer" />
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
