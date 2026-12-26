import React from 'react';
import { Link } from 'react-router-dom';
import { LucideIcon, Mail, Phone, ShieldCheck, FileText, Cookie } from 'lucide-react';
import { siteContent } from '../../data/siteContent';

interface PolicyPageLayoutProps {
  badge: string;
  title: string;
  subtitle: string;
  lastUpdated: string;
  icon: LucideIcon;
  activePath: '/privacy-policy' | '/terms-conditions' | '/cookies-policy';
  children: React.ReactNode;
}

const POLICY_NAV = [
  { label: 'Privacy Policy', path: '/privacy-policy', icon: ShieldCheck },
  { label: 'Terms & Conditions', path: '/terms-conditions', icon: FileText },
  { label: 'Cookies Policy', path: '/cookies-policy', icon: Cookie },
] as const;

export const PolicyPageLayout: React.FC<PolicyPageLayoutProps> = ({
  badge,
  title,
  subtitle,
  lastUpdated,
  icon: Icon,
  activePath,
  children,
}) => {
  return (
    <div className="min-h-screen bg-transparent text-[#182230]">
      {/* Page Header Banner */}
      <section className="bg-[#001A4D] text-white py-14 sm:py-16 border-b border-[#003399]/40">
        <div className="max-w-[1240px] mx-auto px-4 sm:px-6">
          <div className="max-w-3xl space-y-3 text-left">
            <span className="inline-flex items-center gap-2 text-xs uppercase tracking-widest text-[#FFCC00] font-bold px-3 py-1 rounded-full bg-white/10 border border-[#D49B00]/40">
              <Icon className="w-3.5 h-3.5" />
              {badge}
            </span>
            <h1 className="font-serif text-3xl sm:text-5xl text-white font-bold">
              {title}
            </h1>
            <p className="text-sm sm:text-base text-[#FAF5ED]/85 font-light leading-relaxed">
              {subtitle}
            </p>
          </div>
        </div>
      </section>

      {/* Main Content */}
      <section className="py-10 sm:py-14 text-left">
        <div className="max-w-[960px] mx-auto px-4 sm:px-6 space-y-6">
          {/* Quick Policy Switcher */}
          <div className="flex flex-wrap items-center gap-2.5">
            {POLICY_NAV.map((item) => {
              const NavIcon = item.icon;
              const isActive = item.path === activePath;
              return (
                <Link
                  key={item.path}
                  to={item.path}
                  className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs sm:text-[13px] font-semibold border transition-colors ${
                    isActive
                      ? 'bg-[#003399] text-white border-[#003399] shadow-xs'
                      : 'bg-[#FFFDF9] text-[#182230] border-[#E5DCCB] hover:border-[#003399]/50 hover:text-[#003399]'
                  }`}
                >
                  <NavIcon className={`w-3.5 h-3.5 ${isActive ? 'text-[#FFCC00]' : 'text-[#D49B00]'}`} />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </div>

          <div className="bg-[#FFFDF9] rounded-2xl p-6 sm:p-10 lg:p-12 border border-[#E5DCCB] shadow-xs space-y-8">
            <div className="bg-[#FFF8E7] p-4 rounded-xl border-l-4 border-[#D49B00] flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs sm:text-sm text-[#182230]">
                <strong className="text-[#003399]">Last Updated:</strong> {lastUpdated}
              </p>
              <span className="text-xs font-medium text-[#556070]">
                {siteContent.conference.name} · {siteContent.conference.officialDomain}
              </span>
            </div>

            {children}
          </div>
        </div>
      </section>
    </div>
  );
};

export const PolicyContactCard: React.FC<{ introText: string }> = ({ introText }) => {
  const { secretariat, conferenceManager } = siteContent.footer;
  const secretariatTel = (secretariat as { phoneRaw?: string }).phoneRaw || secretariat.phone.replace(/[^+\d]/g, '');
  const managerTel = conferenceManager.phoneRaw || conferenceManager.phone.replace(/[^+\d]/g, '');

  return (
    <div className="space-y-4">
      <p className="text-sm sm:text-[15px] text-[#556070] leading-relaxed">{introText}</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="bg-[#FAF5ED] p-4 rounded-xl border border-[#E5DCCB] space-y-1.5 text-xs sm:text-sm">
          <span className="text-[10.5px] uppercase font-bold tracking-wider text-[#D49B00] block">
            Conference Secretariat
          </span>
          <p className="font-bold text-[#003399]">{secretariat.contactPerson}</p>
          <p className="text-[#556070] text-xs">{secretariat.organization}</p>
          <a
            href={`mailto:${secretariat.email}`}
            className="flex items-center gap-2 text-[#182230] hover:text-[#003399] pt-1 font-medium"
          >
            <Mail className="w-3.5 h-3.5 text-[#D49B00] flex-shrink-0" />
            <span>{secretariat.email}</span>
          </a>
          <a
            href={`tel:${secretariatTel}`}
            className="flex items-center gap-2 text-[#182230] hover:text-[#003399] font-medium"
          >
            <Phone className="w-3.5 h-3.5 text-[#D49B00] flex-shrink-0" />
            <span>{secretariat.phone}</span>
          </a>
        </div>

        <div className="bg-[#FAF5ED] p-4 rounded-xl border border-[#E5DCCB] space-y-1.5 text-xs sm:text-sm">
          <span className="text-[10.5px] uppercase font-bold tracking-wider text-[#D49B00] block">
            Conference Manager
          </span>
          <p className="font-bold text-[#003399]">{conferenceManager.companyName}</p>
          <p className="text-[#556070] text-xs">{conferenceManager.contactPerson}</p>
          <a
            href={`mailto:${conferenceManager.email}`}
            className="flex items-center gap-2 text-[#182230] hover:text-[#003399] pt-1 font-medium"
          >
            <Mail className="w-3.5 h-3.5 text-[#D49B00] flex-shrink-0" />
            <span>{conferenceManager.email}</span>
          </a>
          <a
            href={`tel:${managerTel}`}
            className="flex items-center gap-2 text-[#182230] hover:text-[#003399] font-medium"
          >
            <Phone className="w-3.5 h-3.5 text-[#D49B00] flex-shrink-0" />
            <span>{conferenceManager.phone}</span>
          </a>
        </div>
      </div>
    </div>
  );
};
