import type { ReactNode } from "react";
import { Routes, Route, useLocation } from "react-router-dom";
import Navbar from "./components/Navbar";
import Footer from "./components/Footer";
import ScrollToTop from "./components/ScrollToTop";
import AdminLayout from "./components/admin/AdminLayout";
import Home from "./pages/Home";
import About from "./pages/About";
import Services from "./pages/Services";
import Contact from "./pages/Contact";
import Support from "./pages/Support";
import Ticket from "./pages/Ticket";
import Privacy from "./pages/Privacy";
import NotFound from "./pages/NotFound";
import AdminLogin from "./pages/admin/AdminLogin";
import AdminDashboard from "./pages/admin/AdminDashboard";
import AdminTickets from "./pages/admin/AdminTickets";
import AdminUsers from "./pages/admin/AdminUsers";
import AdminMail from "./pages/admin/AdminMail";
import AdminAdmins from "./pages/admin/AdminAdmins";
import AdminAudit from "./pages/admin/AdminAudit";

/** The console uses its own shell: no public navigation or footer. */
function AdminRoutes() {
  const panel = (node: ReactNode) => <AdminLayout>{node}</AdminLayout>;
  return (
    <Routes>
      <Route path="/admin/login" element={<AdminLogin />} />
      <Route path="/admin" element={panel(<AdminDashboard />)} />
      <Route path="/admin/tickets" element={panel(<AdminTickets />)} />
      <Route path="/admin/users" element={panel(<AdminUsers />)} />
      <Route path="/admin/mail" element={panel(<AdminMail />)} />
      <Route path="/admin/admins" element={panel(<AdminAdmins />)} />
      <Route path="/admin/audit" element={panel(<AdminAudit />)} />
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}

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
          <Route path="*" element={<NotFound />} />
        </Routes>
      </main>
      <Footer />
    </div>
  );
}
