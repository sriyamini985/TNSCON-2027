import React from 'react';
import { FileText } from 'lucide-react';
import { PolicyPageLayout, PolicyContactCard } from '../../components/layout/PolicyPageLayout';

const REFUND_SCHEDULE = [
  { window: '60 days before conference', detail: '90% refund (10% processing fee)' },
  { window: '30 days before conference', detail: '75% refund' },
  { window: '15 days before conference', detail: '50% refund' },
  { window: 'Less than 15 days', detail: 'No refund' },
  { window: 'No-shows', detail: 'No refund' },
];

const REGISTRATION_TERMS = [
  'Registration is confirmed only upon receipt of full payment',
  'All fees are quoted in Indian Rupees (INR) unless otherwise specified',
  'Payment can be made through approved payment methods only',
  'Registration fees are non-transferable between individuals',
  'Group discounts may be available for institutional registrations',
  'Student registrations require valid student ID verification',
];

const CONFERENCE_CHANGES = [
  'Modify the conference program, speakers, or schedule',
  'Change the venue if necessary',
  'Cancel the conference due to circumstances beyond our control',
  'Limit the number of attendees',
];

const CODE_OF_CONDUCT = [
  'Maintain professional behavior at all times',
  'Respect fellow attendees, speakers, and staff',
  'Follow all venue rules and regulations',
  'Not engage in any form of harassment or discrimination',
  'Respect intellectual property rights',
  'Not record sessions without explicit permission',
];

const INTELLECTUAL_PROPERTY = [
  'All conference materials are protected by copyright',
  'Attendees may not reproduce or distribute conference materials without permission',
  'Abstract submissions remain the property of the authors',
  'The conference organizers may use submitted abstracts for conference proceedings',
  'Photography and videography may occur during the event for promotional purposes',
];

const LIABILITY_ITEMS = [
  'Personal injury or property damage',
  'Loss or theft of personal belongings',
  'Travel delays or cancellations',
  'Accommodation issues',
  'Force majeure events',
];

export const TermsConditionsPage: React.FC = () => {
  return (
    <PolicyPageLayout
      badge="Delegate Guidelines & Legal"
      title="Terms & Conditions"
      subtitle="Please read these terms and conditions carefully before registering for the TNSCON 2027 Conference."
      lastUpdated="December 2026"
      icon={FileText}
      activePath="/terms-conditions"
    >
      <section className="space-y-3">
        <h2 className="font-serif text-xl sm:text-2xl font-bold text-[#003399]">
          Acceptance of Terms
        </h2>
        <p className="text-sm sm:text-[15px] text-[#556070] leading-relaxed">
          By registering for the TNSCON 2027 Conference (11th Annual Conference of Telangana Neurosciences Society), you agree to be bound by these Terms and Conditions. If you do not agree to these terms, please do not register for the conference.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="font-serif text-xl sm:text-2xl font-bold text-[#003399]">
          Registration and Payment
        </h2>
        <ul className="list-disc list-inside space-y-1.5 text-sm sm:text-[15px] text-[#182230] pl-2">
          {REGISTRATION_TERMS.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="font-serif text-xl sm:text-2xl font-bold text-[#003399]">
          Cancellation and Refund Policy
        </h2>
        <p className="text-sm sm:text-[15px] text-[#556070] leading-relaxed">
          Cancellation requests must be submitted in writing to the conference organizers:
        </p>
        <ul className="list-disc list-inside space-y-2 text-sm sm:text-[15px] text-[#182230] pl-2">
          {REFUND_SCHEDULE.map((tier) => (
            <li key={tier.window}>
              <strong className="text-[#003399]">{tier.window}:</strong> {tier.detail}
            </li>
          ))}
        </ul>
        <p className="text-sm sm:text-[15px] text-[#556070] leading-relaxed pt-1">
          Refunds will be processed within 30 business days of approval and will be credited to the original payment method.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="font-serif text-xl sm:text-2xl font-bold text-[#003399]">
          Conference Changes and Cancellation
        </h2>
        <p className="text-sm sm:text-[15px] text-[#556070] leading-relaxed">
          The organizers reserve the right to:
        </p>
        <ul className="list-disc list-inside space-y-1.5 text-sm sm:text-[15px] text-[#182230] pl-2">
          {CONFERENCE_CHANGES.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
        <p className="text-sm sm:text-[15px] text-[#556070] leading-relaxed pt-1">
          In case of conference cancellation by organizers, full refunds will be provided. The organizers are not liable for any additional costs incurred by attendees.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="font-serif text-xl sm:text-2xl font-bold text-[#003399]">
          Code of Conduct
        </h2>
        <p className="text-sm sm:text-[15px] text-[#556070] leading-relaxed">
          All attendees are expected to:
        </p>
        <ul className="list-disc list-inside space-y-1.5 text-sm sm:text-[15px] text-[#182230] pl-2">
          {CODE_OF_CONDUCT.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
        <p className="text-sm sm:text-[15px] text-[#556070] leading-relaxed pt-1">
          Violation of the code of conduct may result in removal from the conference without refund.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="font-serif text-xl sm:text-2xl font-bold text-[#003399]">
          Intellectual Property
        </h2>
        <ul className="list-disc list-inside space-y-1.5 text-sm sm:text-[15px] text-[#182230] pl-2">
          {INTELLECTUAL_PROPERTY.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </section>

      <section className="space-y-3">
        <h2 className="font-serif text-xl sm:text-2xl font-bold text-[#003399]">
          Limitation of Liability
        </h2>
        <p className="text-sm sm:text-[15px] text-[#556070] leading-relaxed">
          The conference organizers, sponsors, and venue are not liable for:
        </p>
        <ul className="list-disc list-inside space-y-1.5 text-sm sm:text-[15px] text-[#182230] pl-2">
          {LIABILITY_ITEMS.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
        <p className="text-sm sm:text-[15px] text-[#556070] leading-relaxed pt-1">
          Attendees are advised to obtain appropriate travel and health insurance.
        </p>
      </section>

      <section className="space-y-3">
        <h2 className="font-serif text-xl sm:text-2xl font-bold text-[#003399]">
          Contact Information
        </h2>
        <PolicyContactCard introText="For questions regarding these terms and conditions, please contact:" />
      </section>

      <section className="bg-[#FFF8E7] p-6 rounded-xl border border-[#D49B00]/30 space-y-2">
        <h2 className="font-serif text-lg sm:text-xl font-bold text-[#003399]">
          Governing Law
        </h2>
        <p className="text-sm sm:text-[15px] text-[#556070] leading-relaxed">
          These terms and conditions are governed by the laws of India. Any disputes arising from these terms will be subject to the jurisdiction of the courts in Hyderabad, Telangana.
        </p>
      </section>
    </PolicyPageLayout>
  );
};

export default TermsConditionsPage;
