import type { ReactNode } from "react";
import { Navigate, Routes, Route, useLocation } from "react-router-dom";
import Navbar from "./components/Navbar";
import Footer from "./components/Footer";
import ScrollToTop from "./components/ScrollToTop";
import AdminLayout from "./components/admin/AdminLayout";
import AdminAiGuard from "./components/admin/AdminAiGuard";
import AccountGuard from "./components/account/AccountGuard";
import { AccountProvider } from "./context/AccountContext";
import Home from "./pages/Home";
import About from "./pages/About";
import Services from "./pages/Services";
import Contact from "./pages/Contact";
import Support from "./pages/Support";
import Ticket from "./pages/Ticket";
import Privacy from "./pages/Privacy";
import NotFound from "./pages/NotFound";
import Login from "./pages/account/Login";
import Register from "./pages/account/Register";
import VerifyEmail from "./pages/account/VerifyEmail";
import ForgotPassword from "./pages/account/ForgotPassword";
import ResetPassword from "./pages/account/ResetPassword";
import AccountDashboard from "./pages/account/AccountDashboard";
import AccountTickets from "./pages/account/AccountTickets";
import AccountNewTicket from "./pages/account/AccountNewTicket";
import AccountTicketDetail from "./pages/account/AccountTicketDetail";
import AdminLogin from "./pages/admin/AdminLogin";
import AdminChangePassword from "./pages/admin/AdminChangePassword";
import AdminDashboard from "./pages/admin/AdminDashboard";
import AdminTickets from "./pages/admin/AdminTickets";
import AdminUsers from "./pages/admin/AdminUsers";
import AdminMail from "./pages/admin/AdminMail";
import AdminEmailDomains from "./pages/admin/AdminEmailDomains";
import AdminAdmins from "./pages/admin/AdminAdmins";
import AdminAudit from "./pages/admin/AdminAudit";
import AdminLoginHistory from "./pages/admin/AdminLoginHistory";
import AdminSessions from "./pages/admin/AdminSessions";
import AdminImpersonations from "./pages/admin/AdminImpersonations";
import AdminAiDashboard from "./pages/admin/ai/AdminAiDashboard";
import AdminAiProviders from "./pages/admin/ai/AdminAiProviders";
import AdminAiModels from "./pages/admin/ai/AdminAiModels";
import AdminAiRouting from "./pages/admin/ai/AdminAiRouting";
import AdminAiApiKeys from "./pages/admin/ai/AdminAiApiKeys";
import AdminAiLogs from "./pages/admin/ai/AdminAiLogs";
import AdminAiStatistics from "./pages/admin/ai/AdminAiStatistics";
import AdminAiUsers from "./pages/admin/ai/AdminAiUsers";
import AdminAiKnowledge from "./pages/admin/ai/AdminAiKnowledge";
import AdminAiSupport from "./pages/admin/ai/AdminAiSupport";
import AdminAiQuota from "./pages/admin/ai/AdminAiQuota";
import AiChatDock from "./components/ai/AiChatDock";

/** The console uses its own shell: no public navigation or footer. */
function AdminRoutes() {
  const panel = (node: ReactNode) => <AdminLayout>{node}</AdminLayout>;
  // Owner-only AI pages: navigation is filtered in AdminLayout, direct URL
  // access is checked here, and every API call is re-checked on the server.
  const aiPanel = (node: ReactNode) => panel(<AdminAiGuard>{node}</AdminAiGuard>);
  return (
    <Routes>
      <Route path="/admin/login" element={<AdminLogin />} />
      <Route path="/admin/change-password" element={<AdminChangePassword />} />
      <Route path="/admin" element={panel(<AdminDashboard />)} />
      <Route path="/admin/tickets" element={panel(<AdminTickets />)} />
      <Route path="/admin/users" element={panel(<AdminUsers />)} />
      <Route path="/admin/mail" element={panel(<AdminMail />)} />
      <Route path="/admin/settings/email-domains" element={panel(<AdminEmailDomains />)} />
      <Route path="/admin/admins" element={panel(<AdminAdmins />)} />
      <Route path="/admin/login-history" element={panel(<AdminLoginHistory />)} />
      <Route path="/admin/sessions" element={panel(<AdminSessions />)} />
      <Route path="/admin/audit" element={panel(<AdminAudit />)} />
      <Route path="/admin/impersonations" element={panel(<AdminImpersonations />)} />
      <Route path="/admin/ai" element={aiPanel(<AdminAiDashboard />)} />
      <Route path="/admin/ai/providers" element={aiPanel(<AdminAiProviders />)} />
      <Route path="/admin/ai/models" element={aiPanel(<AdminAiModels />)} />
      <Route path="/admin/ai/routing" element={aiPanel(<AdminAiRouting />)} />
      <Route path="/admin/ai/api-keys" element={aiPanel(<AdminAiApiKeys />)} />
      <Route path="/admin/ai/logs" element={aiPanel(<AdminAiLogs />)} />
      <Route path="/admin/ai/statistics" element={aiPanel(<AdminAiStatistics />)} />
      <Route path="/admin/ai/users" element={aiPanel(<AdminAiUsers />)} />
      <Route path="/admin/ai/knowledge" element={aiPanel(<AdminAiKnowledge />)} />
      <Route path="/admin/ai/support" element={aiPanel(<AdminAiSupport />)} />
      <Route path="/admin/ai/quota" element={aiPanel(<AdminAiQuota />)} />
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}

const guarded = (node: ReactNode) => <AccountGuard>{node}</AccountGuard>;

export default function App() {
  const location = useLocation();

  if (location.pathname.startsWith("/admin")) {
    return (
      <>
        <ScrollToTop />
        <AdminRoutes />
      </>
    );
  }

  return (
    <AccountProvider>
      <AiChatDock>
        <div className="flex min-h-screen flex-col bg-white">
          <ScrollToTop />
          <Navbar />
          <main className="flex-1">
            <Routes>
              <Route path="/" element={<Home />} />
              <Route path="/about" element={<About />} />
              <Route path="/services" element={<Services />} />
              <Route path="/contact" element={<Contact />} />
              <Route path="/support" element={<Support />} />
              <Route path="/ticket" element={<Ticket />} />
              <Route path="/privacy" element={<Privacy />} />

              {/* Registered account entry points */}
              <Route path="/register" element={<Register />} />
              <Route path="/login" element={<Login />} />
              <Route path="/verify-email" element={<VerifyEmail />} />
              <Route path="/forgot-password" element={<ForgotPassword />} />
              <Route path="/reset-password" element={<ResetPassword />} />

              {/* Signed-in account area */}
              <Route path="/account" element={guarded(<AccountDashboard />)} />
              <Route path="/account/tickets" element={guarded(<AccountTickets />)} />
              <Route path="/account/tickets/new" element={guarded(<AccountNewTicket />)} />
              <Route path="/account/tickets/:id" element={guarded(<AccountTicketDetail />)} />
              {/* Legacy URL: the only AI chat entry is now the floating dock. */}
              <Route path="/ai-chat" element={<Navigate to="/" replace />} />

              <Route path="*" element={<NotFound />} />
            </Routes>
          </main>
          <Footer />
        </div>
      </AiChatDock>
    </AccountProvider>
  );
}
