import React, { createContext, useContext, useState, useEffect } from 'react';
import { INITIAL_APPLICANTS, REGISTRATION_STATUSES } from '../data/mockData';
import { api } from '../services/api';

const AppContext = createContext();

export function AppProvider({ children }) {
  // Routing / View State: 'home', 'auth', 'form', 'student-dashboard', 'admin-dashboard', 'verification', 'selection', 'reports'
  const [currentPage, setCurrentPage] = useState('home');
  const [pageParam, setPageParam] = useState(null);

  // User Auth State: null (guest), student object, or admin object
  const [currentUser, setCurrentUser] = useState(null);

  // Master Applicants Data
  const [applicants, setApplicants] = useState(import.meta.env.DEV ? INITIAL_APPLICANTS : []);

  // Selected applicant for detailed admin verification panel
  const [selectedApplicantId, setSelectedApplicantId] = useState('PPDB-2026-00412');

  // Announcement publication flag (Admin controls this)
  const [isAnnouncementPublished, setIsAnnouncementPublished] = useState(false);

  // Global Edge State Simulator: 'normal', 'loading', 'empty', 'error'
  const [globalSimState, setGlobalSimState] = useState('normal');

  // Backend connection status
  const [isBackendConnected, setIsBackendConnected] = useState(false);

  // Toast feedback
  const [toast, setToast] = useState(null);

  const showToast = (message, type = 'success') => {
    setToast({ message, type });
    setTimeout(() => {
      setToast(null);
    }, 3500);
  };

  const navigateTo = (page, param = null) => {
    setCurrentPage(page);
    setPageParam(param);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Sync data with backend on load
  const refreshBackendData = async () => {
    try {
      await api.getPublicInfo();
      setIsBackendConnected(true);

      const ann = await api.getPublicAnnouncement();
      if (ann && typeof ann.isPublished === 'boolean') {
        setIsAnnouncementPublished(ann.isPublished);
      }

      // If user is admin, fetch real applicants list
      const token = sessionStorage.getItem('ppdb_token');
      if (token && currentUser?.role === 'admin') {
        const res = await api.getAdminApplicants();
        if (res && Array.isArray(res.applicants)) {
          // Normalize applicant format
          const formatted = res.applicants.map((a) => ({
            id: a.id,
            nisn: a.nisn,
            nama: a.nama,
            jenisKelamin: a.jenisKelamin || 'Laki-laki',
            sekolahAsal: a.sekolahAsal || 'SD Asal',
            nilaiRataRata: a.nilaiRataRata || 85.0,
            jalur: a.jalur || 'Reguler',
            status: a.status || REGISTRATION_STATUSES.SUBMITTED,
            revisiNote: a.revisi_notes || '',
            dokumen: {}
          }));
          setApplicants(formatted);
        }
      } else if (token && currentUser?.role === 'student') {
        const res = await api.getStudentRegistration();
        const reg = res?.registration;
        if (reg) {
          const student = reg.studentProfile || {};
          const parent = reg.parentProfile || {};
          const school = reg.schoolOrigin || {};
          setApplicants([{
            id: reg.id,
            nisn: reg.nisn,
            nik: student.nik || '',
            nama: student.nama_lengkap || currentUser.nama,
            tempatLahir: student.tempat_lahir || '',
            tanggalLahir: student.tanggal_lahir || '',
            jenisKelamin: student.jenis_kelamin || '',
            agama: student.agama || '',
            alamat: student.alamat_lengkap || '',
            namaAyah: parent.nama_ayah || '',
            namaIbu: parent.nama_ibu || '',
            whatsappOrtu: parent.no_whatsapp || '',
            sekolahAsal: school.nama_sekolah || '',
            nilaiRataRata: school.nilai_rata_rata ?? 0,
            jalur: reg.jalur,
            status: reg.status,
            revisiNote: reg.revisiNotes || '',
            dokumen: reg.documents || {}
          }]);
        }
      }
    } catch {
      // Keep the UI in an error state when the backend is unreachable.
      setIsBackendConnected(false);
    }
  };

  useEffect(() => {
    refreshBackendData();
  }, [currentUser]);

  useEffect(() => {
    const token = sessionStorage.getItem('ppdb_token');
    if (!token) return;
    api.getMe().then(({ user }) => {
      if (user) setCurrentUser(user);
    }).catch(() => {
      sessionStorage.removeItem('ppdb_token');
      setCurrentUser(null);
    });
  }, []);

  // Login handler
  const establishSession = (res, expectedRole) => {
    if (!res?.token || res.user?.role !== expectedRole) {
      throw new Error('Respons autentikasi tidak valid. Silakan hubungi panitia.');
    }
    sessionStorage.setItem('ppdb_token', res.token);
    setCurrentUser(res.user);
    setIsBackendConnected(true);
    navigateTo(expectedRole === 'admin' ? 'admin-dashboard' : 'student-dashboard');
    showToast(expectedRole === 'admin'
      ? `Berhasil masuk sebagai Panitia (${res.user.nama})`
      : `Berhasil masuk sebagai Calon Siswa (${res.user.nama})`, 'success');
  };

  const login = async (role, credentials) => {
    const res = await api.login(credentials?.identifier, credentials?.password);
    establishSession(res, role);
  };

  const register = async ({ nisn, nama, email, password }) => {
    const res = await api.register(nisn, nama, email, password);
    establishSession(res, 'student');
  };

  const logout = () => {
    sessionStorage.removeItem('ppdb_token');
    setCurrentUser(null);
    navigateTo('home');
    showToast('Anda telah keluar dari sistem.', 'info');
  };

  // Submit new registration from student form
  const submitRegistration = async (newRecord) => {
    try {
      await api.saveStudentRegistration(newRecord);
      await api.submitRegistration();
      setIsBackendConnected(true);
      navigateTo('student-dashboard');
      showToast('Pendaftaran Anda berhasil dikirim ke Panitia!', 'success');
      return true;
    } catch (err) {
      showToast(err.message || 'Pendaftaran gagal dikirim. Periksa koneksi dan coba lagi.', 'error');
      return false;
    }
  };

  // Admin updates applicant verification status
  const updateApplicantStatus = async (id, newStatus, revisiNote = '') => {
    try {
      if (newStatus === REGISTRATION_STATUSES.VERIFIED) {
        await api.verifyApplicant(id);
      } else if (newStatus === REGISTRATION_STATUSES.NEEDS_REVISION) {
        await api.requestRevision(id, revisiNote);
      } else if (newStatus === REGISTRATION_STATUSES.NOT_ACCEPTED) {
        await api.rejectApplicant(id);
      }
    } catch (err) {
      showToast(err.message || 'Status pendaftaran gagal diperbarui.', 'error');
      return;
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
    try {
      await api.setSelectionDecision(id, decision);
    } catch (err) {
      showToast(err.message || 'Keputusan seleksi gagal disimpan.', 'error');
      return;
    }

    setApplicants((prev) =>
      prev.map((app) => (app.id === id ? { ...app, status: decision } : app))
    );
    showToast(`Keputusan seleksi ${id} ditetapkan: ${decision}`, 'info');
  };

  const togglePublishAnnouncement = async () => {
    try {
      const res = await api.togglePublishAnnouncement();
      if (res && typeof res.isAnnouncementPublished === 'boolean') {
        setIsAnnouncementPublished(res.isAnnouncementPublished);
        showToast(res.message, 'success');
        return;
      }
    } catch (err) {
      showToast(err.message || 'Status pengumuman gagal diperbarui.', 'error');
    }
  };

  return (
    <AppContext.Provider
      value={{
        currentPage,
        pageParam,
        navigateTo,
        currentUser,
        login,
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
