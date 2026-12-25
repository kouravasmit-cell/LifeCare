import {
  ProtectedRoute,
} from '../components/auth/ProtectedRoute';
import { PublicRoute, RootRedirect } from '../components/auth/PublicRoute';
import { DashboardLayout } from '../components/layout/DashboardLayout';
import { DashboardPage } from '../pages/DashboardPage';
import { DoctorInformationPage } from '../pages/DoctorInformationPage';
import { LoginPage } from '../pages/LoginPage';
import { MedicalRecordsPage } from '../pages/MedicalRecordsPage';
import { NotFoundPage } from '../pages/NotFoundPage';
import { ProfilePage } from '../pages/ProfilePage';
import { RegisterPage } from '../pages/RegisterPage';
import { UploadReportsPage } from '../pages/UploadReportsPage';

export const appRoutes = [
  {
    path: '/',
    element: <RootRedirect />,
  },
  {
    path: '/login',
    element: (
      <PublicRoute>
        <LoginPage />
      </PublicRoute>
    ),
  },
  {
    path: '/register',
    element: (
      <PublicRoute>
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
    ],
  },
  {
    path: '*',
    element: <NotFoundPage />,
  },
];
