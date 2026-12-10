import React from 'react';
import { ShieldCheck } from 'lucide-react';
import { PolicyPageLayout, PolicyContactCard } from '../../components/layout/PolicyPageLayout';

const PRIVACY_LIST_SECTIONS = [
  {
    title: 'Information We Collect',
    intro:
      'We collect information you provide directly to us, such as when you register for the conference, submit abstracts, or contact us:',
    items: [
      'Personal information (name, email address, phone number)',
      'Professional information (institution, specialty, credentials)',
      'Registration and payment information',
      'Abstract submissions and research data',
      'Communication preferences',
    ],
  },
  {
    title: 'How We Use Your Information',
    intro: 'We use the information we collect to:',
    items: [
      'Process your conference registration and payments',
      'Communicate with you about the conference',
      'Review and manage abstract submissions',
      'Provide delegate support and respond to inquiries',
      'Send you conference updates and relevant academic information',
      'Improve our services and conference experience',
    ],
  },
  {
    title: 'Information Sharing',
    intro:
      'We do not sell, trade, or otherwise transfer your personal information to third parties without your consent, except in the following circumstances:',
    items: [
      'With service providers who assist us in operating the conference',
      'When required by law or to protect our rights',
      'With your explicit consent for specific purposes',
      'In anonymized form for research and statistical purposes',
    ],
  },
];

const YOUR_RIGHTS = [
  'Access and update your personal information',
  'Request deletion of your personal data',
  'Opt-out of marketing or non-essential communications',
  'Request a copy of your data',
  'Lodge a complaint with relevant authorities',
];

export const PrivacyPolicyPage: React.FC = () => {
  return (
    <PolicyPageLayout
      badge="Legal & Data Governance"
      title="Privacy Policy"
      subtitle="Your privacy is important to us. This policy explains how TNSCON 2027 and the Telangana Neurosciences Society collect, use, and protect your information."
      lastUpdated="December 2026"
      icon={ShieldCheck}
      activePath="/privacy-policy"
    >
      {PRIVACY_LIST_SECTIONS.map((section) => (
        <section key={section.title} className="space-y-3">
          <h2 className="font-serif text-xl sm:text-2xl font-bold text-[#003399]">
            {section.title}
          </h2>
          <p className="text-sm sm:text-[15px] text-[#556070] leading-relaxed">
            {section.intro}
          </p>
          <ul className="list-disc list-inside space-y-1.5 text-sm sm:text-[15px] text-[#182230] pl-2">
            {section.items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </section>
      ))}

      <section className="space-y-3">
        <h2 className="font-serif text-xl sm:text-2xl font-bold text-[#003399]">
          Data Security
        </h2>
        <p className="text-sm sm:text-[15px] text-[#556070] leading-relaxed">
          We implement appropriate security measures to protect your personal information against unauthorized access, alteration, disclosure, or destruction. However, no method of transmission over the internet is 100% secure.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="font-serif text-xl sm:text-2xl font-bold text-[#003399]">
          Your Rights
        </h2>
        <p className="text-sm sm:text-[15px] text-[#556070] leading-relaxed">
          You have the right to:
        </p>
        <ul className="list-disc list-inside space-y-1.5 text-sm sm:text-[15px] text-[#182230] pl-2">
          {YOUR_RIGHTS.map((right) => (
            <li key={right}>{right}</li>
          ))}
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="font-serif text-xl sm:text-2xl font-bold text-[#003399]">
          Contact Us
        </h2>
        <PolicyContactCard introText="If you have any questions about this Privacy Policy or our data practices, please contact us:" />
      </section>

      <section className="bg-[#FFF8E7] p-6 rounded-xl border border-[#D49B00]/30 space-y-2">
        <h2 className="font-serif text-lg sm:text-xl font-bold text-[#003399]">
          Changes to This Policy
        </h2>
        <p className="text-sm sm:text-[15px] text-[#556070] leading-relaxed">
          We may update this Privacy Policy from time to time. We will notify you of any changes by posting the new Privacy Policy on this page and updating the &ldquo;Last Updated&rdquo; date.
        </p>
      </section>
    </PolicyPageLayout>
  );
};

export default PrivacyPolicyPage;
