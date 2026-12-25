import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { INITIAL_APPLICANTS, MOCK_USERS, REGISTRATION_STATUSES } from '../data/mockData';
import { api } from '../services/api';

const AppContext = createContext();

export function mapRegistrationToRecord(reg, fallbackUser = null) {
  const sp = reg.studentProfile || {};
  const pp = reg.parentProfile || {};
  const so = reg.schoolOrigin || {};

  return {
    id: reg.id,
    nisn: reg.nisn || fallbackUser?.nisn || '',
    email: reg.email || fallbackUser?.email || '',
    nik: sp.nik || '',
    nama: sp.nama_lengkap || fallbackUser?.nama || '',
    tempatLahir: sp.tempat_lahir || '',
    tanggalLahir: sp.tanggal_lahir || '',
    jenisKelamin: sp.jenis_kelamin || 'Laki-laki',
    agama: sp.agama || 'Islam',
    alamat: sp.alamat_lengkap || '',
    namaAyah: pp.nama_ayah || '',
    pekerjaanAyah: pp.pekerjaan_ayah || '',
    namaIbu: pp.nama_ibu || '',
    pekerjaanIbu: pp.pekerjaan_ibu || '',
    whatsappOrtu: pp.no_whatsapp || '',
    sekolahAsal: so.nama_sekolah || '',
    npsnAsal: so.npsn || '',
    tahunLulus: so.tahun_lulus || '2026',
    nilaiRataRata: so.nilai_rata_rata ?? 0,
    jalur: reg.jalur || 'Reguler',
    waktuDaftar: reg.submittedAt ? new Date(reg.submittedAt).toLocaleString('id-ID') : 'Belum dikirim',
    status: reg.status || REGISTRATION_STATUSES.DRAFT,
    revisiNote: reg.revisiNotes || '',
    dokumen: reg.documents || { kk: null, akta: null, pasfoto: null, skl: null }
  };
}

export function AppProvider({ children }) {
  // Routing / View State: 'home', 'auth', 'form', 'student-dashboard', 'admin-dashboard', 'verification', 'selection', 'reports'
  const [currentPage, setCurrentPage] = useState('home');
  const [pageParam, setPageParam] = useState(null);

  // User Auth State: null (guest), student object, or admin object
  const [currentUser, setCurrentUser] = useState(null);

  // Master Applicants Data
  const [applicants, setApplicants] = useState(import.meta.env.DEV ? INITIAL_APPLICANTS : []);

  // Selected applicant for detailed admin verification panel
  const [selectedApplicantId, setSelectedApplicantId] = useState('');

  // Announcement publication flag (Admin controls this)
  const [isAnnouncementPublished, setIsAnnouncementPublished] = useState(false);

  // Global Edge State Simulator: 'normal', 'loading', 'empty', 'error'
  const [globalSimState, setGlobalSimState] = useState('normal');

  // Backend connection status
  const [isBackendConnected, setIsBackendConnected] = useState(false);

  // Toast feedback
  const [toast, setToast] = useState(null);

  const showToast = useCallback((message, type = 'success') => {
    setToast({ message, type });
    setTimeout(() => {
      setToast(null);
    }, 3500);
  }, []);

  const navigateTo = useCallback((page, param = null) => {
    setCurrentPage(page);
    setPageParam(param);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  // Restore authenticated session on initial load if JWT token exists
  useEffect(() => {
    const token = localStorage.getItem('ppdb_token');
    if (!token) return;

    let active = true;
    api.getMe()
      .then((res) => {
        if (active && res?.user) {
          setCurrentUser(res.user);
          setIsBackendConnected(true);
        }
      })
      .catch(() => {
        localStorage.removeItem('ppdb_token');
      });

    return () => {
      active = false;
    };
  }, []);

  // Sync data with backend
  const refreshBackendData = useCallback(async (userOverride = undefined) => {
    const activeUser = userOverride !== undefined ? userOverride : currentUser;
    try {
      await api.getPublicInfo();
      setIsBackendConnected(true);

      const ann = await api.getPublicAnnouncement();
      if (ann && typeof ann.isPublished === 'boolean') {
        setIsAnnouncementPublished(ann.isPublished);
      }

      const token = localStorage.getItem('ppdb_token');
      if (token && activeUser?.role === 'admin') {
        const res = await api.getAdminApplicants();
        if (res && Array.isArray(res.applicants)) {
          const formatted = res.applicants.map((a) => ({
            id: a.id,
            nisn: a.nisn,
            nama: a.nama,
            jenisKelamin: a.jenisKelamin || 'Laki-laki',
            sekolahAsal: a.sekolahAsal || '-',
            nilaiRataRata: a.nilaiRataRata ?? 0,
            jalur: a.jalur || 'Reguler',
            status: a.status || REGISTRATION_STATUSES.SUBMITTED,
            revisiNote: a.revisi_notes || '',
            dokumen: { kk: null, akta: null, pasfoto: null, skl: null }
          }));
          setApplicants(formatted);
          setSelectedApplicantId((prev) => prev || formatted[0]?.id || '');
        }
      } else if (token && activeUser?.role === 'student') {
        const res = await api.getStudentRegistration();
        if (res?.registration) {
          const record = mapRegistrationToRecord(res.registration, activeUser);
          setApplicants([record]);
        }
      }
    } catch {
      setIsBackendConnected(false);
    }
  }, [currentUser]);

  useEffect(() => {
    refreshBackendData();
  }, [refreshBackendData]);

  // Login handler
  const login = async (role, credentials = null) => {
    const isManualSubmit = Boolean(credentials?.identifier && credentials?.password);
    const identifier = credentials?.identifier || (
      role === 'admin' ? 'panitia.ppdb@smpn1harapan.sch.id' : '0098765432'
    );
    const password = credentials?.password || 'password123';

    try {
      const res = await api.login(identifier, password, role);
      if (res && res.token) {
        localStorage.setItem('ppdb_token', res.token);
        setCurrentUser(res.user);
        setIsBackendConnected(true);
        await refreshBackendData(res.user);

        if (res.user.role === 'admin') {
          navigateTo('admin-dashboard');
          showToast(`Berhasil masuk sebagai Panitia (${res.user.nama})`, 'success');
        } else {
          navigateTo('student-dashboard');
          showToast(`Berhasil masuk sebagai Calon Siswa (${res.user.nama})`, 'success');
        }
        return res;
      }
    } catch (err) {
      if (isManualSubmit || !import.meta.env.DEV) {
        throw err;
      }
    }

    // Fallback demo-only ketika DevTools quick-login diklik saat backend offline di mode DEV
    if (role === 'admin') {
      setCurrentUser(MOCK_USERS.admin);
      navigateTo('admin-dashboard');
      showToast('Masuk sebagai Panitia PPDB (Mode Offline Demo)', 'info');
    } else {
      setCurrentUser(MOCK_USERS.student);
      navigateTo('student-dashboard');
      showToast('Masuk sebagai Calon Siswa (Mode Offline Demo)', 'info');
    }
  };

  // Register new student account
  const register = async ({ nisn, nama, email, password }) => {
    const res = await api.register(nisn, nama, email, password);
    if (res && res.token) {
      localStorage.setItem('ppdb_token', res.token);
      setCurrentUser(res.user);
      setIsBackendConnected(true);
      await refreshBackendData(res.user);
      navigateTo('form');
      showToast(`Akun berhasil dibuat! Silakan lengkapi formulir pendaftaran Anda.`, 'success');
    }
    return res;
  };

  const logout = () => {
    localStorage.removeItem('ppdb_token');
    setCurrentUser(null);
    setApplicants(import.meta.env.DEV ? INITIAL_APPLICANTS : []);
    navigateTo('home');
    showToast('Anda telah keluar dari sistem.', 'info');
  };

  // Save draft & submit registration from student form
  const submitRegistration = async (newRecord) => {
    const token = localStorage.getItem('ppdb_token');
    if (token) {
      await api.saveStudentRegistration(newRecord);
      await api.submitRegistration();
      setIsBackendConnected(true);
      await refreshBackendData();
      navigateTo('student-dashboard');
      showToast('Pendaftaran Anda berhasil dikirim ke Panitia!', 'success');
      return;
    }

    // Offline dev demo fallback when no JWT token is present
    const id = newRecord.id || `PPDB-2026-${String(Math.floor(400 + Math.random() * 99)).padStart(5, '0')}`;
    const formatted = {
      ...newRecord,
      id,
      nilaiRataRata: parseFloat(newRecord.nilaiRataRata) || 0,
      waktuDaftar: 'Baru saja',
      status: REGISTRATION_STATUSES.SUBMITTED,
      revisiNote: ''
    };
    setApplicants((prev) => [formatted, ...prev]);
    if (!currentUser) setCurrentUser(MOCK_USERS.student);
    navigateTo('student-dashboard');
    showToast('Pendaftaran berhasil dikirim (Mode Offline Demo).', 'info');
  };

  // Admin updates applicant verification status
  const updateApplicantStatus = async (id, newStatus, revisiNote = '') => {
    const token = localStorage.getItem('ppdb_token');
    if (token) {
      if (newStatus === REGISTRATION_STATUSES.VERIFIED) {
        await api.verifyApplicant(id);
      } else if (newStatus === REGISTRATION_STATUSES.NEEDS_REVISION) {
        await api.requestRevision(id, revisiNote);
      } else if (newStatus === REGISTRATION_STATUSES.NOT_ACCEPTED) {
        await api.rejectApplicant(id);
      }
    }

    setApplicants((prev) =>
      prev.map((app) => {
        if (app.id === id) {
          return {
            ...app,
            status: newStatus,
            revisiNote: revisiNote || app.revisiNote
          };
        }
        return app;
      })
    );
    showToast(`Status pendaftaran ${id} diperbarui menjadi "${newStatus}".`, 'success');
  };

  // Toggle selection decision (Accepted / Not Accepted)
  const setSelectionDecision = async (id, decision) => {
    const token = localStorage.getItem('ppdb_token');
    if (token) {
      await api.setSelectionDecision(id, decision);
    }

    setApplicants((prev) =>
      prev.map((app) => (app.id === id ? { ...app, status: decision } : app))
    );
    showToast(`Keputusan seleksi ${id} ditetapkan: ${decision}`, 'info');
  };

  const togglePublishAnnouncement = async () => {
    const token = localStorage.getItem('ppdb_token');
    if (token) {
      const res = await api.togglePublishAnnouncement();
      if (res && typeof res.isAnnouncementPublished === 'boolean') {
        setIsAnnouncementPublished(res.isAnnouncementPublished);
        showToast(res.message, 'success');
        return;
      }
    }

    setIsAnnouncementPublished((prev) => {
      const next = !prev;
      showToast(
        next
          ? 'Pengumuman hasil seleksi BERHASIL DITERBITKAN ke seluruh siswa!'
          : 'Pengumuman ditarik kembali ke DRAFT.',
        next ? 'success' : 'info'
      );
      return next;
    });
  };

  return (
    <AppContext.Provider
      value={{
        currentPage,
        pageParam,
        navigateTo,
        currentUser,
        login,
        register,
        logout,
        applicants,
        selectedApplicantId,
        setSelectedApplicantId,
        isAnnouncementPublished,
        togglePublishAnnouncement,
        updateApplicantStatus,
        setSelectionDecision,
        submitRegistration,
        globalSimState,
        setGlobalSimState,
        isBackendConnected,
        refreshBackendData,
        toast,
        showToast
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useApp() {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return context;
}
