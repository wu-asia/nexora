import { Link } from "react-router-dom";
import { Mail, Github, Linkedin, Twitter, Instagram, Lock } from "lucide-react";
import { SITE_CONFIG, SERVICES } from "../config/site";

export default function Footer() {
  const year = new Date().getFullYear();

  return (
    <footer className="border-t border-slate-200 bg-ink-900 text-slate-400">
      <div className="container-mw container-px py-16">
        <div className="grid gap-12 md:grid-cols-2 lg:grid-cols-4">
          {/* Brand */}
          <div className="lg:col-span-2">
            <Link to="/" className="flex items-center gap-2 text-lg font-bold text-white">
              <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-gradient-to-br from-brand-500 to-accent-500">
                <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="2.5">
                  <path d="M5 19V5l14 14V5" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </span>
              {SITE_CONFIG.name}
            </Link>
            <p className="mt-4 max-w-sm text-sm leading-relaxed text-slate-400">
              {SITE_CONFIG.description}
            </p>
            {/* Social */}
            <div className="mt-6 flex items-center gap-3">
              {SITE_CONFIG.social.github && (
                <a
                  href={SITE_CONFIG.social.github}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/5 text-slate-400 transition-colors hover:bg-white/10 hover:text-white"
                  aria-label="GitHub"
                >
                  <Github className="h-4 w-4" />
                </a>
              )}
              {SITE_CONFIG.social.linkedin && (
                <a
                  href={SITE_CONFIG.social.linkedin}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/5 text-slate-400 transition-colors hover:bg-white/10 hover:text-white"
                  aria-label="LinkedIn"
                >
                  <Linkedin className="h-4 w-4" />
                </a>
              )}
              {SITE_CONFIG.social.twitter && (
                <a
                  href={SITE_CONFIG.social.twitter}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/5 text-slate-400 transition-colors hover:bg-white/10 hover:text-white"
                  aria-label="X (Twitter)"
                >
                  <Twitter className="h-4 w-4" />
                </a>
              )}
              {SITE_CONFIG.social.instagram && (
                <a
                  href={SITE_CONFIG.social.instagram}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/5 text-slate-400 transition-colors hover:bg-white/10 hover:text-white"
                  aria-label="Instagram"
                >
                  <Instagram className="h-4 w-4" />
                </a>
              )}
              {SITE_CONFIG.contactEmails.map((email) => (
                <a
                  key={email}
                  href={`mailto:${email}`}
                  className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/5 text-slate-400 transition-colors hover:bg-white/10 hover:text-white"
                  aria-label={`Email: ${email}`}
                >
                  <Mail className="h-4 w-4" />
                </a>
              ))}
            </div>
          </div>

          {/* Services */}
          <div>
            <h3 className="text-sm font-semibold text-white">Services</h3>
            <ul className="mt-4 space-y-3 text-sm">
              {SERVICES.map((s) => (
                <li key={s.id}>
                  <Link
                    to={`/services#${s.id}`}
                    className="text-slate-400 transition-colors hover:text-brand-400"
                  >
                    {s.title}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          {/* Links */}
          <div>
            <h3 className="text-sm font-semibold text-white">Company</h3>
            <ul className="mt-4 space-y-3 text-sm">
              <li>
                <Link to="/about" className="text-slate-400 transition-colors hover:text-brand-400">
                  About Us
                </Link>
              </li>
              <li>
                <Link to="/services" className="text-slate-400 transition-colors hover:text-brand-400">
                  Services
                </Link>
              </li>
              <li>
                <Link to="/contact" className="text-slate-400 transition-colors hover:text-brand-400">
                  Contact
                </Link>
              </li>
              <li>
                <Link to="/support" className="text-slate-400 transition-colors hover:text-brand-400">
                  Support Center
                </Link>
              </li>
              <li>
                <Link to="/ticket" className="text-slate-400 transition-colors hover:text-brand-400">
                  Track a Ticket
                </Link>
              </li>
              <li>
                <Link to="/login" className="text-slate-400 transition-colors hover:text-brand-400">
                  Sign In
                </Link>
              </li>
              <li>
                <Link to="/register" className="text-slate-400 transition-colors hover:text-brand-400">
                  Create Account
                </Link>
              </li>
              <li>
                <Link to="/account" className="text-slate-400 transition-colors hover:text-brand-400">
                  My Account
                </Link>
              </li>
              <li>
                <Link to="/privacy" className="text-slate-400 transition-colors hover:text-brand-400">
                  Privacy Policy
                </Link>
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-12 border-t border-white/10 pt-8">
          <div className="flex flex-col items-center gap-5 text-xs text-slate-500 md:flex-row md:justify-between">
            <p>
              &copy; {year} {SITE_CONFIG.name}. All rights reserved.
            </p>

            <nav
              aria-label="Support and staff links"
              className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2"
            >
              <Link
                to="/support"
                className="transition-colors hover:text-brand-400"
              >
                Feedback &amp; Support
              </Link>
              <Link to="/ticket" className="transition-colors hover:text-brand-400">
                Track a ticket
              </Link>
              <Link to="/login" className="transition-colors hover:text-brand-400">
                Account sign-in
              </Link>
              <span aria-hidden="true" className="hidden h-3 w-px bg-white/15 sm:block" />
              <Link
                to="/admin"
                className="inline-flex items-center gap-1.5 transition-colors hover:text-brand-400"
                title="Staff sign-in"
              >
                <Lock className="h-3 w-3" />
                Staff Sign-in
              </Link>
            </nav>

            <p className="hidden md:block">{SITE_CONFIG.tagline}</p>
          </div>
        </div>
      </div>
    </footer>
  );
}
