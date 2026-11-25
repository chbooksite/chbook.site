import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { AuthProvider } from './lib/auth-context'
import { ProtectedRoute } from './components/ProtectedRoute'
import Login from './pages/Login'
import Onboarding from './pages/Onboarding'
import Dashboard from './pages/Dashboard'
import Members from './pages/Members'
import MemberProfile from './pages/MemberProfile'
import Calendar from './pages/Calendar'
import Attendance from './pages/Attendance'
import Coverage from './pages/Coverage'
import Settings from './pages/Settings'

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<Login />} />

          {/* Rutas protegidas: requieren sesión */}
          <Route element={<ProtectedRoute />}>
            <Route path="/onboarding" element={<Onboarding />} />
            <Route path="/" element={<Dashboard />} />
            <Route path="/miembros" element={<Members />} />
            <Route path="/miembros/:id" element={<MemberProfile />} />
            <Route path="/calendario" element={<Calendar />} />
            <Route path="/asistencia" element={<Attendance />} />
            <Route path="/cobertura" element={<Coverage />} />
            <Route path="/ajustes" element={<Settings />} />
          </Route>

          {/* Cualquier otra ruta → al inicio */}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  )
}
