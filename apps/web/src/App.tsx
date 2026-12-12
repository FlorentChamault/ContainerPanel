import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AuthProvider } from "./auth/AuthContext";
import RequireAuth from "./auth/RequireAuth";
import DashboardLayout from "./components/DashboardLayout";
import AdminArea from "./pages/admin/AdminArea";
import AdminBackups from "./pages/admin/AdminBackups";
import AdminCaddy from "./pages/admin/AdminCaddy";
import AdminEvents from "./pages/admin/AdminEvents";
import AdminFirewall from "./pages/admin/AdminFirewall";
import AdminNotifications from "./pages/admin/AdminNotifications";
import AdminSecurity from "./pages/admin/AdminSecurity";
import AdminServices from "./pages/admin/AdminServices";
import AdminSsh from "./pages/admin/AdminSsh";
import AdminStorage from "./pages/admin/AdminStorage";
import AdminUpdates from "./pages/admin/AdminUpdates";
import AddService from "./pages/AddService";
import Dashboard from "./pages/Dashboard";
import Login from "./pages/Login";
import NewProject from "./pages/NewProject";
import ProjectDetail from "./pages/ProjectDetail";
import Projects from "./pages/Projects";

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route
            element={
              <RequireAuth>
                <DashboardLayout />
              </RequireAuth>
            }
          >
            <Route path="/" element={<Dashboard />} />
            <Route path="/projects" element={<Projects />} />
            <Route path="/projects/new" element={<NewProject />} />
            <Route path="/projects/:id" element={<ProjectDetail />} />
            <Route path="/projects/:id/services/new" element={<AddService />} />
            <Route path="/admin" element={<AdminArea />}>
              <Route index element={<Navigate to="events" replace />} />
              <Route path="events" element={<AdminEvents />} />
              <Route path="services" element={<AdminServices />} />
              <Route path="storage" element={<AdminStorage />} />
              <Route path="images" element={<Navigate to="/admin/storage" replace />} />
              <Route path="firewall" element={<AdminFirewall />} />
              <Route path="caddy" element={<AdminCaddy />} />
              <Route path="ssh" element={<AdminSsh />} />
              <Route path="backups" element={<AdminBackups />} />
              <Route path="security" element={<AdminSecurity />} />
              <Route path="notifications" element={<AdminNotifications />} />
              <Route path="updates" element={<AdminUpdates />} />
            </Route>
          </Route>
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}
