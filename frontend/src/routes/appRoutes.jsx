/* eslint-disable react-refresh/only-export-components */
import { lazy, Suspense } from 'react';
import { ProtectedRoute } from '../components/auth/ProtectedRoute';
import { PublicRoute, RootRedirect } from '../components/auth/PublicRoute';
import { RoleRoute } from '../components/auth/RoleRoute';
import { DashboardLayout } from '../components/layout/DashboardLayout';
import { ConsentsPage } from '../pages/ConsentsPage';
import { DashboardPage } from '../pages/DashboardPage';
import { DoctorInformationPage } from '../pages/DoctorInformationPage';
import { FindDoctorsPage } from '../pages/FindDoctorsPage';
import { LoginPage } from '../pages/LoginPage';
import { MedicalRecordsPage } from '../pages/MedicalRecordsPage';
import { NotFoundPage } from '../pages/NotFoundPage';
import { ProfilePage } from '../pages/ProfilePage';
import { RegisterPage } from '../pages/RegisterPage';
import { UploadReportsPage } from '../pages/UploadReportsPage';

const AdminLayout = lazy(() =>
  import('../components/layout/AdminLayout').then((m) => ({
    default: m.AdminLayout,
  })),
);
const DoctorLayout = lazy(() =>
  import('../components/layout/DoctorLayout').then((m) => ({
    default: m.DoctorLayout,
  })),
);
const AdminAuditLogsPage = lazy(() =>
  import('../pages/admin/AdminAuditLogsPage').then((m) => ({
    default: m.AdminAuditLogsPage,
  })),
);
const AdminDashboardPage = lazy(() =>
  import('../pages/admin/AdminDashboardPage').then((m) => ({
    default: m.AdminDashboardPage,
  })),
);
const AdminVerificationsPage = lazy(() =>
  import('../pages/admin/AdminVerificationsPage').then((m) => ({
    default: m.AdminVerificationsPage,
  })),
);
const DoctorAccessHistoryPage = lazy(() =>
  import('../pages/doctor/DoctorAccessHistoryPage').then((m) => ({
    default: m.DoctorAccessHistoryPage,
  })),
);
const DoctorDashboardPage = lazy(() =>
  import('../pages/doctor/DoctorDashboardPage').then((m) => ({
    default: m.DoctorDashboardPage,
  })),
);
const DoctorLoginPage = lazy(() =>
  import('../pages/doctor/DoctorLoginPage').then((m) => ({
    default: m.DoctorLoginPage,
  })),
);
const DoctorMedicalRecordsPage = lazy(() =>
  import('../pages/doctor/DoctorMedicalRecordsPage').then((m) => ({
    default: m.DoctorMedicalRecordsPage,
  })),
);
const DoctorPatientsPage = lazy(() =>
  import('../pages/doctor/DoctorPatientsPage').then((m) => ({
    default: m.DoctorPatientsPage,
  })),
);
const DoctorProfilePage = lazy(() =>
  import('../pages/doctor/DoctorProfilePage').then((m) => ({
    default: m.DoctorProfilePage,
  })),
);
const DoctorRegisterPage = lazy(() =>
  import('../pages/doctor/DoctorRegisterPage').then((m) => ({
    default: m.DoctorRegisterPage,
  })),
);
const DoctorVerificationPage = lazy(() =>
  import('../pages/doctor/DoctorVerificationPage').then((m) => ({
    default: m.DoctorVerificationPage,
  })),
);

function withRouteFallback(element) {
  return (
    <Suspense
      fallback={
        <main className="auth-loading" role="status" aria-live="polite">
          <span className="brand-mark">+</span>
          <p>Loading page...</p>
        </main>
      }
    >
      {element}
    </Suspense>
  );
}

export const appRoutes = [
  {
    path: '/',
    element: <RootRedirect />,
  },
  {
    path: '/login',
    element: (
      <PublicRoute portalRole="patient">
        <LoginPage />
      </PublicRoute>
    ),
  },
  {
    path: '/register',
    element: (
      <PublicRoute portalRole="patient">
        <RegisterPage />
      </PublicRoute>
    ),
  },
  {
    path: '/dashboard',
    element: (
      <ProtectedRoute>
        <DashboardLayout />
      </ProtectedRoute>
    ),
    children: [
      { index: true, element: <DashboardPage /> },
      { path: 'profile', element: <ProfilePage /> },
      { path: 'medical-records', element: <MedicalRecordsPage /> },
      { path: 'upload-reports', element: <UploadReportsPage /> },
      { path: 'doctor-information', element: <DoctorInformationPage /> },
      { path: 'find-doctors', element: <FindDoctorsPage /> },
      { path: 'consents', element: <ConsentsPage /> },
    ],
  },
  {
    path: '/doctor/login',
    element: (
      <PublicRoute portalRole="doctor">
        {withRouteFallback(<DoctorLoginPage />)}
      </PublicRoute>
    ),
  },
  {
    path: '/doctor/register',
    element: (
      <PublicRoute portalRole="doctor">
        {withRouteFallback(<DoctorRegisterPage />)}
      </PublicRoute>
    ),
  },
  {
    path: '/doctor',
    element: (
      <RoleRoute allowedRoles={['doctor']} loginPath="/doctor/login">
        {withRouteFallback(<DoctorLayout />)}
      </RoleRoute>
    ),
    children: [
      { index: true, element: withRouteFallback(<DoctorDashboardPage />) },
      { path: 'profile', element: withRouteFallback(<DoctorProfilePage />) },
      { path: 'verification', element: withRouteFallback(<DoctorVerificationPage />) },
      { path: 'patients', element: withRouteFallback(<DoctorPatientsPage />) },
      {
        path: 'patients/:patientUid/records',
        element: withRouteFallback(<DoctorMedicalRecordsPage />),
      },
      { path: 'access-history', element: withRouteFallback(<DoctorAccessHistoryPage />) },
    ],
  },
  {
    path: '/admin',
    element: (
      <RoleRoute allowedRoles={['admin']} loginPath="/login">
        {withRouteFallback(<AdminLayout />)}
      </RoleRoute>
    ),
    children: [
      { index: true, element: withRouteFallback(<AdminDashboardPage />) },
      { path: 'verifications', element: withRouteFallback(<AdminVerificationsPage />) },
      { path: 'audit-logs', element: withRouteFallback(<AdminAuditLogsPage />) },
    ],
  },
  {
    path: '*',
    element: <NotFoundPage />,
  },
];
