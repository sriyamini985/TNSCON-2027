import React from 'react';
import { Cookie } from 'lucide-react';
import { PolicyPageLayout, PolicyContactCard } from '../../components/layout/PolicyPageLayout';

const COOKIE_CATEGORIES = [
  {
    name: 'Essential Cookies',
    description:
      'These cookies are necessary for the website to function properly and cannot be disabled.',
    items: [
      'Session management',
      'Security features',
      'Basic website functionality',
      'Form submission handling',
    ],
    cardClass: 'bg-[#EBF1FA] border-[#003399]/20',
    titleClass: 'text-[#003399]',
  },
  {
    name: 'Analytics Cookies',
    description: 'These cookies help us understand how visitors interact with our website.',
    items: [
      'Google Analytics',
      'Page view tracking',
      'User behavior analysis',
      'Performance monitoring',
    ],
    cardClass: 'bg-[#EEF6F0] border-emerald-700/20',
    titleClass: 'text-emerald-900',
  },
  {
    name: 'Functional Cookies',
    description: 'These cookies enable enhanced functionality and personalization.',
    items: [
      'Language preferences',
      'User interface settings',
      'Registration form data',
      'Accessibility features',
    ],
    cardClass: 'bg-[#F4EFFA] border-purple-700/20',
    titleClass: 'text-purple-900',
  },
  {
    name: 'Marketing Cookies',
    description:
      'These cookies are used to deliver relevant announcements and track campaign effectiveness.',
    items: [
      'Social media integration',
      'Communication personalization',
      'Campaign tracking',
      'Outreach updates',
    ],
    cardClass: 'bg-[#FFF8E7] border-[#D49B00]/30',
    titleClass: 'text-[#8A6200]',
  },
];

const THIRD_PARTY_COOKIES = [
  { name: 'Google Analytics', detail: 'For website analytics and performance tracking' },
  { name: 'Social Media Platforms', detail: 'For social sharing and integration' },
  { name: 'Payment Processors', detail: 'For secure payment processing' },
  { name: 'Video Platforms', detail: 'For embedded video content' },
  { name: 'Map Services', detail: 'For location and venue information' },
];

const DISABLING_IMPACTS = [
  'Registration forms may not save your progress',
  'User preferences may not be remembered',
  'Some interactive features may be limited',
  'Analytics data may be incomplete',
  'Social media integration may not work',
];

const RETENTION_PERIODS = [
  { type: 'Session Cookies', period: 'Deleted when you close your browser' },
  { type: 'Persistent Cookies', period: 'Stored for a specific period (usually 1–2 years)' },
  { type: 'Analytics Cookies', period: 'Typically stored for 2 years' },
  { type: 'Marketing Cookies', period: 'Usually stored for 30 days to 1 year' },
];

export const CookiesPolicyPage: React.FC = () => {
  return (
    <PolicyPageLayout
      badge="Site Preferences & Storage"
      title="Cookies Policy"
      subtitle="Learn how TNSCON 2027 uses cookies and similar technologies to improve your experience on our website."
      lastUpdated="December 2026"
      icon={Cookie}
      activePath="/cookies-policy"
    >
      <section className="space-y-3">
        <h2 className="font-serif text-xl sm:text-2xl font-bold text-[#003399]">
          What Are Cookies?
        </h2>
        <p className="text-sm sm:text-[15px] text-[#556070] leading-relaxed">
          Cookies are small text files that are stored on your device when you visit our website. They help us provide you with a better experience by remembering your preferences and understanding how you use our site.
        </p>
      </section>

      <section className="space-y-4">
        <h2 className="font-serif text-xl sm:text-2xl font-bold text-[#003399]">
          Types of Cookies We Use
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {COOKIE_CATEGORIES.map((category) => (
            <div
              key={category.name}
              className={`p-5 rounded-xl border space-y-2 ${category.cardClass}`}
            >
              <h3 className={`text-base font-bold ${category.titleClass}`}>
                {category.name}
              </h3>
              <p className="text-xs sm:text-sm text-[#556070] leading-relaxed">
                {category.description}
              </p>
              <ul className="list-disc list-inside text-xs sm:text-sm text-[#182230] space-y-1 pt-1">
                {category.items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="font-serif text-xl sm:text-2xl font-bold text-[#003399]">
          Third-Party Cookies
        </h2>
        <p className="text-sm sm:text-[15px] text-[#556070] leading-relaxed">
          Our website may contain content from third-party services that may set their own cookies:
        </p>
        <ul className="list-disc list-inside space-y-1.5 text-sm sm:text-[15px] text-[#182230] pl-2">
          {THIRD_PARTY_COOKIES.map((service) => (
            <li key={service.name}>
              <strong className="text-[#003399]">{service.name}:</strong> {service.detail}
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-4">
        <h2 className="font-serif text-xl sm:text-2xl font-bold text-[#003399]">
          Managing Your Cookie Preferences
        </h2>
        <p className="text-sm sm:text-[15px] text-[#556070] leading-relaxed">
          You can control and manage cookies in several ways:
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="bg-[#FAF5ED] p-4 rounded-xl border border-[#E5DCCB] space-y-2">
            <h3 className="font-bold text-sm text-[#003399]">Browser Settings</h3>
            <p className="text-xs sm:text-sm text-[#556070]">Most browsers allow you to:</p>
            <ul className="list-disc list-inside text-xs sm:text-sm text-[#182230] space-y-1">
              <li>View and delete cookies</li>
              <li>Block cookies from specific sites</li>
              <li>Block third-party cookies</li>
              <li>Clear all cookies when you close the browser</li>
            </ul>
          </div>
          <div className="bg-[#FAF5ED] p-4 rounded-xl border border-[#E5DCCB] space-y-2">
            <h3 className="font-bold text-sm text-[#003399]">Cookie Consent &amp; Controls</h3>
            <p className="text-xs sm:text-sm text-[#556070] leading-relaxed">
              Where cookie consent prompts are shown, you can choose which optional cookie categories to accept or decline, or adjust them anytime via your browser privacy settings.
            </p>
          </div>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="font-serif text-xl sm:text-2xl font-bold text-[#003399]">
          Impact of Disabling Cookies
        </h2>
        <p className="text-sm sm:text-[15px] text-[#556070] leading-relaxed">
          If you choose to disable cookies, some features of our website may not function properly:
        </p>
        <ul className="list-disc list-inside space-y-1.5 text-sm sm:text-[15px] text-[#182230] pl-2">
          {DISABLING_IMPACTS.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="font-serif text-xl sm:text-2xl font-bold text-[#003399]">
          Data Retention
        </h2>
        <p className="text-sm sm:text-[15px] text-[#556070] leading-relaxed">
          Different types of cookies are stored for different periods:
        </p>
        <ul className="list-disc list-inside space-y-1.5 text-sm sm:text-[15px] text-[#182230] pl-2">
          {RETENTION_PERIODS.map((item) => (
            <li key={item.type}>
              <strong className="text-[#003399]">{item.type}:</strong> {item.period}
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="font-serif text-xl sm:text-2xl font-bold text-[#003399]">
          Contact Us
        </h2>
        <PolicyContactCard introText="If you have any questions about our use of cookies, please contact us:" />
      </section>

      <section className="bg-[#FFF8E7] p-6 rounded-xl border border-[#D49B00]/30 space-y-2">
        <h2 className="font-serif text-lg sm:text-xl font-bold text-[#003399]">
          Updates to This Policy
        </h2>
        <p className="text-sm sm:text-[15px] text-[#556070] leading-relaxed">
          We may update this Cookies Policy from time to time to reflect changes in our practices or for other operational, legal, or regulatory reasons. Please check this page periodically for updates.
        </p>
      </section>
    </PolicyPageLayout>
  );
};

export default CookiesPolicyPage;
