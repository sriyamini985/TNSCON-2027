import React, { useState, useEffect, useRef } from 'react';
import { useSearchParams, useLocation, useNavigate, Link } from 'react-router-dom';
import {
  CheckCircle2,
  AlertCircle,
  Download,
  ArrowRight,
  ShieldCheck,
  Search,
  Sparkles,
  CreditCard,
  Loader2,
  RefreshCw,
  Clock,
  XCircle
} from 'lucide-react';
import { registrationCategories, registrationTariffGrid } from '../../data/conferenceData';
import { InteractiveHoverButton } from '../../components/ui/InteractiveHoverButton';
import { api } from '../../services/api';
import { loadRazorpayCheckoutScript } from '../../services/razorpayCheckout';
import { generateRegistrationReceiptPDF } from '../../services/receiptGenerator';
import { RegistrationFormData } from '../../types/types';

const PENDING_PAYMENT_STORAGE_KEY = 'tnscon_pending_razorpay_reg';
const SHOW_LIVE_TEST_CATEGORY = import.meta.env.VITE_ENABLE_TEST_PAYMENT_TIER === 'true';

const getInitialIstSlab = (): 'earlyBird' | 'regular' | 'spot' => {
  const nowIst = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
  if (nowIst <= '2027-01-15') return 'earlyBird';
  if (nowIst <= '2027-02-25') return 'regular';
  return 'spot';
};

const SLAB_LABELS: Record<'earlyBird' | 'regular' | 'spot', { short: string; banner: string }> = {
  earlyBird: { short: 'Early Bird', banner: 'Early Bird Active (Till 15th Jan 2027)' },
  regular: { short: 'Regular', banner: 'Regular Slab Active (Till 25th Feb 2027)' },
  spot: { short: 'Spot', banner: 'Spot Slab Active (From 26th Feb 2027)' }
};

const LIVE_TEST_CATEGORY_CARD = {
  id: 'live-test-10',
  name: 'Live Payment Test (₹10)',
  description: 'Temporary ₹10 category for verifying live Razorpay payment & webhook flow.',
  fee: 10,
  slabs: { earlyBird: 10, regular: 10, spot: 10, workshop: null },
  workshopAvailable: false,
  workshopFee: 0,
  badge: '₹10 Test',
  features: ['Temporary live Razorpay gateway verification (₹10 exact)']
};

export const RegistrationPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const preselectedCategory = searchParams.get('category');
  const successRegIdParam = searchParams.get('regId');

  const [activeTab, setActiveTab] = useState<'register' | 'fees' | 'lookup'>('register');
  const [currentStep, setCurrentStep] = useState<1 | 2 | 3>(1);
  const [activeSlab, setActiveSlab] = useState<'earlyBird' | 'regular' | 'spot'>(getInitialIstSlab);
  const [termsAccepted, setTermsAccepted] = useState(false);

  const availableCategories = SHOW_LIVE_TEST_CATEGORY
    ? [...registrationCategories, LIVE_TEST_CATEGORY_CARD]
    : registrationCategories;

  // Form State
  const initialCategory = preselectedCategory && availableCategories.some(c => c.name === preselectedCategory)
    ? preselectedCategory
    : registrationCategories[0].name;
  const initialFound = availableCategories.find(c => c.name === initialCategory) || registrationCategories[0];
  const initialBase = initialFound.slabs?.[getInitialIstSlab()] ?? initialFound.fee;
  const initialGst = initialCategory === LIVE_TEST_CATEGORY_CARD.name ? 0 : Math.round(initialBase * 0.18);

  const [formData, setFormData] = useState<RegistrationFormData>({
    title: 'Dr.',
    firstName: '',
    lastName: '',
    gender: 'Male',
    speciality: 'Neurosurgery',
    attendNeurologyCme: 'Yes',
    designation: 'Consultant',
    qualification: 'MCh / DM / DNB',
    medicalCouncilNo: '',
    hospital: '',
    address: '',
    city: 'Hyderabad',
    state: 'Telangana',
    pinCode: '',
    mobile: '',
    email: '',
    category: initialCategory,
    baseFee: initialBase,
    workshopFee: 0,
    subtotalFee: initialBase,
    gstFee: initialGst,
    fee: initialBase + initialGst,
    includeWorkshop: false,
    transactionId: '',
    paymentScreenshot: null
  });

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [paymentStage, setPaymentStage] = useState<'idle' | 'creating_order' | 'checkout_open' | 'verifying'>('idle');
  const [paymentNotice, setPaymentNotice] = useState<{
    type: 'info' | 'warning' | 'error';
    title: string;
    message: string;
  } | null>(null);
  const [pendingSession, setPendingSession] = useState<{
    registrationId: string;
    orderId: string;
    fee: number;
    category: string;
    paymentStatus: string;
  } | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [completedRegistration, setCompletedRegistration] = useState<any | null>(null);
  const paymentLockRef = useRef(false);

  // Status Lookup State
  const [lookupQuery, setLookupQuery] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [lookupResult, setLookupResult] = useState<any | null>(null);
  const [lookupError, setLookupError] = useState('');

  // Fetch active tariff slab from server on mount
  useEffect(() => {
    api.getTariffs()
      .then((res) => {
        if (res?.activeSlab && ['earlyBird', 'regular', 'spot'].includes(res.activeSlab)) {
          setActiveSlab(res.activeSlab);
        }
      })
      .catch(() => {});
  }, []);

  // Synchronize category fee, active slab, specialty-gated workshop add-on, and 18% GST
  useEffect(() => {
    if (SHOW_LIVE_TEST_CATEGORY && formData.category === LIVE_TEST_CATEGORY_CARD.name) {
      setFormData(prev => ({
        ...prev,
        baseFee: 10,
        workshopFee: 0,
        subtotalFee: 10,
        gstFee: 0,
        fee: 10,
        includeWorkshop: false
      }));
      return;
    }

    const found = registrationCategories.find(c => c.name === formData.category) || registrationCategories[0];
    const base = found.slabs?.[activeSlab] ?? found.fee;

    // Per organizing guidelines: Only Neurosurgery is eligible for Hands-on Workshop
    const canHaveWorkshop = found.workshopAvailable && formData.speciality === 'Neurosurgery';
    const willIncludeWorkshop = canHaveWorkshop && formData.includeWorkshop;
    const workshop = willIncludeWorkshop ? (found.workshopFee || 6000) : 0;

    const subtotal = base + workshop;
    const gst = Math.round(subtotal * 0.18); // 18% GST
    const total = subtotal + gst;

    setFormData(prev => ({
      ...prev,
      baseFee: base,
      workshopFee: workshop,
      subtotalFee: subtotal,
      gstFee: gst,
      fee: total,
      includeWorkshop: formData.speciality === 'Neurology' ? false : willIncludeWorkshop
    }));
  }, [formData.category, formData.speciality, formData.includeWorkshop, activeSlab]);

  // Recover pending or completed registration after browser refresh or direct /registration/success navigation
  useEffect(() => {
    const checkRecovery = async () => {
      const targetId =
        successRegIdParam ||
        (() => {
          try {
            const raw = sessionStorage.getItem(PENDING_PAYMENT_STORAGE_KEY);
            return raw ? JSON.parse(raw)?.registrationId : null;
          } catch {
            return null;
          }
        })();

      if (!targetId) return;

      try {
        const res = await api.getRazorpayPaymentStatus(targetId);
        const reg = res.registration;
        if (!reg) return;

        if (reg.paymentStatus === 'Paid' || reg.registrationStatus === 'Verified') {
          try {
            sessionStorage.removeItem(PENDING_PAYMENT_STORAGE_KEY);
          } catch {}
          setCompletedRegistration(reg);
          setCurrentStep(3);
          setPaymentNotice(null);
        } else if (location.pathname.endsWith('/success') || successRegIdParam) {
          setPendingSession({
            registrationId: reg.registrationId,
            orderId: reg.razorpayOrderId || '',
            fee: reg.fee,
            category: reg.category,
            paymentStatus: reg.paymentStatus
          });
          setCurrentStep(2);
          setPaymentNotice({
            type: reg.paymentStatus === 'Failed' ? 'error' : 'warning',
            title:
              reg.paymentStatus === 'Verification Pending'
                ? 'Payment Verification Pending'
                : reg.paymentStatus === 'Failed'
                ? 'Previous Payment Attempt Failed'
                : 'Payment Not Completed Yet',
            message: `Registration ${reg.registrationId} is saved with status "${reg.paymentStatus}". You can complete or re-verify your payment below.`
          });
        } else {
          try {
            const raw = sessionStorage.getItem(PENDING_PAYMENT_STORAGE_KEY);
            if (raw) {
              const saved = JSON.parse(raw);
              if (saved?.formData) {
                setFormData((prev) => ({ ...prev, ...saved.formData }));
              }
            }
          } catch {}
          setPendingSession({
            registrationId: reg.registrationId,
            orderId: reg.razorpayOrderId || '',
            fee: reg.fee,
            category: reg.category,
            paymentStatus: reg.paymentStatus
          });
          setCurrentStep(2);
          setPaymentNotice({
            type: 'info',
            title: 'Pending Registration Restored',
            message: `Your registration (${reg.registrationId}) was preserved after page refresh. Complete your payment below or click "Check Payment Status" if you already paid.`
          });
        }
      } catch {
        // Ignore stale session entries
      }
    };

    checkRecovery();
  }, [successRegIdParam, location.pathname]);

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
    const { name, value } = e.target;
    setFormData(prev => ({ ...prev, [name]: value }));
  };

  const handleStep1Next = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage('');
    setPaymentNotice(null);
    if (!formData.firstName.trim() || !formData.hospital.trim() || !formData.mobile.trim() || !formData.email.trim()) {
      setErrorMessage('Please fill in all mandatory delegate contact and hospital details.');
      return;
    }
    const cleanEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!cleanEmail.test(formData.email.trim())) {
      setErrorMessage('Please enter a valid email address.');
      return;
    }
    const cleanMobile = formData.mobile.replace(/\D/g, '');
    if (cleanMobile.length < 10 || cleanMobile.length > 13) {
      setErrorMessage('Please enter a valid 10-digit mobile number.');
      return;
    }
    if (!termsAccepted) {
      setErrorMessage('Please confirm that you have read and accepted the Terms & Conditions, Cancellation/Refund Policy, and Privacy Policy.');
      return;
    }
    setCurrentStep(2);
  };

  const handleRazorpayCheckout = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (paymentLockRef.current || isSubmitting) return;

    setErrorMessage('');
    setPaymentNotice(null);
    paymentLockRef.current = true;
    setIsSubmitting(true);
    setPaymentStage('creating_order');

    try {
      const scriptLoaded = await loadRazorpayCheckoutScript();
      if (!scriptLoaded || !window.Razorpay) {
        throw new Error('Unable to load Razorpay Checkout. Please check your internet connection and disable any script blockers.');
      }

      const orderRes = await api.createRazorpayOrder({
        ...formData,
        termsAccepted
      } as RegistrationFormData);
      const { keyId, order, registration } = orderRes;

      if (!keyId || !order?.id) {
        throw new Error('Payment gateway returned an incomplete order response.');
      }

      const pendingInfo = {
        registrationId: registration.registrationId,
        orderId: order.id,
        fee: registration.fee,
        category: registration.category,
        paymentStatus: registration.paymentStatus || 'Pending'
      };
      setPendingSession(pendingInfo);

      try {
        sessionStorage.setItem(
          PENDING_PAYMENT_STORAGE_KEY,
          JSON.stringify({
            ...pendingInfo,
            formData: {
              ...formData,
              paymentScreenshot: null
            }
          })
        );
      } catch {}

      setPaymentStage('checkout_open');

      const fullName = `${formData.title || ''} ${formData.firstName} ${formData.lastName || ''}`.trim();
      const rzp = new window.Razorpay({
        key: keyId,
        amount: order.amount,
        currency: order.currency || 'INR',
        name: 'TNSCON 2027',
        description: `${formData.category} Registration${formData.includeWorkshop ? ' + Workshop' : ''} (${registration.registrationId})`,
        image: `${window.location.origin}/assets/images/tnscon_logo.png`,
        order_id: order.id,
        prefill: {
          name: fullName,
          email: formData.email.trim(),
          contact: formData.mobile.trim()
        },
        notes: {
          registrationId: registration.registrationId,
          category: formData.category,
          speciality: formData.speciality || 'Neurosurgery'
        },
        theme: {
          color: '#003399'
        },
        modal: {
          escape: true,
          confirm_close: true,
          ondismiss: async () => {
            try {
              await api.markRazorpayPaymentStatus({
                registrationId: registration.registrationId,
                razorpayOrderId: order.id,
                status: 'Cancelled',
                reason: 'Delegate closed Razorpay checkout window.'
              });
            } catch {}

            setPendingSession((prev) =>
              prev ? { ...prev, paymentStatus: 'Cancelled' } : prev
            );
            setPaymentNotice({
              type: 'warning',
              title: 'Payment Window Closed',
              message: `Your registration (${registration.registrationId}) is saved as Pending Payment. Click "Pay via Razorpay" whenever you are ready to complete your payment.`
            });
            setPaymentStage('idle');
            setIsSubmitting(false);
            paymentLockRef.current = false;
          }
        },
        handler: async (response) => {
          setPaymentStage('verifying');
          setErrorMessage('');
          try {
            const verifyRes = await api.verifyRazorpayPayment({
              registrationId: registration.registrationId,
              razorpay_order_id: response.razorpay_order_id,
              razorpay_payment_id: response.razorpay_payment_id,
              razorpay_signature: response.razorpay_signature
            });

            if (verifyRes.status === 'Paid') {
              try {
                sessionStorage.removeItem(PENDING_PAYMENT_STORAGE_KEY);
              } catch {}
              setPendingSession(null);
              setCompletedRegistration(verifyRes.registration);
              setCurrentStep(3);
              navigate(`/registration/success?regId=${encodeURIComponent(verifyRes.registration.registrationId)}`, {
                replace: true
              });
            } else {
              setPendingSession((prev) =>
                prev ? { ...prev, paymentStatus: verifyRes.status || 'Verification Pending' } : prev
              );
              setPaymentNotice({
                type: 'info',
                title: 'Payment Verification Pending',
                message: `Your payment was authorized and is awaiting final confirmation from Razorpay for registration ${registration.registrationId}. Click "Check Payment Status" in a few moments.`
              });
            }
          } catch (verifyErr: any) {
            setErrorMessage(
              verifyErr.message ||
                'Payment verification failed. If money was debited, click "Check Payment Status" to reconcile.'
            );
          } finally {
            setPaymentStage('idle');
            setIsSubmitting(false);
            paymentLockRef.current = false;
          }
        }
      });

      rzp.on('payment.failed', async (failedResp) => {
        const reason =
          failedResp?.error?.description ||
          failedResp?.error?.reason ||
          'Payment failed at Razorpay gateway.';
        const failedPaymentId = failedResp?.error?.metadata?.payment_id;
        try {
          await api.markRazorpayPaymentStatus({
            registrationId: registration.registrationId,
            razorpayOrderId: order.id,
            razorpayPaymentId: failedPaymentId,
            status: 'Failed',
            reason
          });
        } catch {}

        setPendingSession((prev) =>
          prev ? { ...prev, paymentStatus: 'Failed' } : prev
        );
        setPaymentNotice({
          type: 'error',
          title: 'Payment Failed',
          message: `${reason} Your registration (${registration.registrationId}) is preserved — you can retry payment below.`
        });
        setPaymentStage('idle');
        setIsSubmitting(false);
        paymentLockRef.current = false;
      });

      rzp.open();
    } catch (err: any) {
      setErrorMessage(err.message || 'Unable to initiate Razorpay payment. Please try again.');
      setPaymentStage('idle');
      setIsSubmitting(false);
      paymentLockRef.current = false;
    }
  };

  const handleCheckPendingStatus = async () => {
    const targetId = pendingSession?.registrationId || pendingSession?.orderId;
    if (!targetId) return;
    setErrorMessage('');
    try {
      setIsSubmitting(true);
      const res = await api.getRazorpayPaymentStatus(targetId);
      const reg = res.registration;
      if (reg && (reg.paymentStatus === 'Paid' || reg.registrationStatus === 'Verified')) {
        try {
          sessionStorage.removeItem(PENDING_PAYMENT_STORAGE_KEY);
        } catch {}
        setPendingSession(null);
        setCompletedRegistration(reg);
        setCurrentStep(3);
        navigate(`/registration/success?regId=${encodeURIComponent(reg.registrationId)}`, {
          replace: true
        });
      } else if (reg) {
        setPendingSession((prev) =>
          prev ? { ...prev, paymentStatus: reg.paymentStatus } : prev
        );
        setPaymentNotice({
          type: reg.paymentStatus === 'Failed' ? 'error' : 'info',
          title: `Current Status: ${reg.paymentStatus}`,
          message: `Registration ${reg.registrationId} has not been marked Paid yet. You can retry payment anytime using the button below.`
        });
      }
    } catch (err: any) {
      setErrorMessage(err.message || 'Could not refresh payment status.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDownloadPDF = () => {
    if (completedRegistration) {
      generateRegistrationReceiptPDF({
        registrationId: completedRegistration.registrationId,
        formData: {
          ...formData,
          firstName: formData.firstName || completedRegistration.name || 'Delegate',
          hospital: formData.hospital || completedRegistration.hospital || '',
          mobile: formData.mobile || completedRegistration.mobile || '',
          email: formData.email || completedRegistration.email || '',
          category: completedRegistration.category || formData.category,
          speciality: completedRegistration.speciality || formData.speciality,
          baseFee: completedRegistration.baseFee ?? formData.baseFee,
          workshopFee: completedRegistration.workshopFee ?? formData.workshopFee,
          gstFee: completedRegistration.gstFee ?? formData.gstFee,
          fee: completedRegistration.fee ?? formData.fee,
          transactionId: completedRegistration.razorpayPaymentId || completedRegistration.transactionId || ''
        },
        submittedAt: completedRegistration.paidAt || completedRegistration.createdAt,
        paymentStatus: completedRegistration.paymentStatus,
        razorpayOrderId: completedRegistration.razorpayOrderId,
        razorpayPaymentId: completedRegistration.razorpayPaymentId,
        paymentMethod: completedRegistration.paymentMethod,
        paidAt: completedRegistration.paidAt
      });
    }
  };

  const handleLookupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lookupQuery.trim()) return;
    setLookupError('');
    setLookupResult(null);
    try {
      setIsSearching(true);
      const res = await api.getRegistrationStatus(lookupQuery.trim());
      setLookupResult(res.registration);
    } catch (err: any) {
      setLookupError(err.message || 'No registration record found matching this query.');
    } finally {
      setIsSearching(false);
    }
  };

  return (
    <div className="min-h-screen bg-transparent text-[#182230]">
      
      {/* Banner */}
      <section className="bg-[#001A4D] border-b border-[#003399]/40 text-white py-14 sm:py-16 text-left relative overflow-hidden">
        <div 
          className="absolute -top-32 -right-32 w-80 h-80 rounded-full bg-[#D49B00]/15 blur-3xl pointer-events-none" 
          aria-hidden="true" 
        />
        <div className="max-w-[1240px] mx-auto px-4 sm:px-6 relative z-10">
          <div className="max-w-3xl space-y-3">
            <span className="text-xs uppercase tracking-widest text-[#FFCC00] font-bold px-3 py-1 rounded-full bg-white/10 border border-white/15">
              Official Conference Registration
            </span>
            <h1 className="font-serif text-3xl sm:text-5xl text-white font-bold tracking-tight">
              Delegate Registration Portal
            </h1>
            <p className="text-sm sm:text-base text-[#FAF5ED]/85 font-light leading-relaxed">
              Secure your delegate credentials for TNSCON 2027. Early Bird tariffs are currently in effect through 15th January 2027.
            </p>
          </div>
        </div>
      </section>

      {/* Main Container */}
      <section className="py-10 sm:py-12">
        <div className="max-w-[1240px] mx-auto px-4 sm:px-6">
          
          {/* Top Tabs */}
          <div className="flex overflow-x-auto no-scrollbar border-b border-[#E5DCCB] mb-8 gap-1 whitespace-nowrap">
            <button
              onClick={() => setActiveTab('register')}
              className={`py-3 px-4 sm:px-6 font-bold text-xs sm:text-sm border-b-2 cursor-pointer transition-colors whitespace-nowrap ${
                activeTab === 'register'
                  ? 'border-[#003399] text-[#003399] bg-[#FFFDF9] rounded-t-lg'
                  : 'border-transparent text-[#556070] hover:text-[#003399]'
              }`}
            >
              Registration Workflow
            </button>
            <button
              onClick={() => setActiveTab('fees')}
              className={`py-3 px-4 sm:px-6 font-bold text-xs sm:text-sm border-b-2 cursor-pointer transition-colors whitespace-nowrap ${
                activeTab === 'fees'
                  ? 'border-[#003399] text-[#003399] bg-[#FFFDF9] rounded-t-lg'
                  : 'border-transparent text-[#556070] hover:text-[#003399]'
              }`}
            >
              Fee Structure & Tariff Grid
            </button>
            <button
              onClick={() => setActiveTab('lookup')}
              className={`py-3 px-4 sm:px-6 font-bold text-xs sm:text-sm border-b-2 cursor-pointer transition-colors whitespace-nowrap ${
                activeTab === 'lookup'
                  ? 'border-[#003399] text-[#003399] bg-[#FFFDF9] rounded-t-lg'
                  : 'border-transparent text-[#556070] hover:text-[#003399]'
              }`}
            >
              Track Registration Status
            </button>
          </div>

          {/* TAB 1: REGISTRATION WORKFLOW */}
          {activeTab === 'register' && (
            <div className="max-w-4xl mx-auto bg-[#FFFDF9] rounded-2xl p-6 sm:p-10 border border-[#E5DCCB] shadow-sm text-left">
              
              {/* Stepper Header */}
              {currentStep < 3 && (
                <div className="flex items-center justify-between mb-8 pb-6 border-b border-[#E5DCCB]">
                  <div className="flex items-center gap-3">
                    <div className={`w-8 h-8 rounded-full flex items-center justify-center font-bold text-xs ${
                      currentStep === 1 ? 'bg-[#003399] text-white' : 'bg-emerald-600 text-white'
                    }`}>
                      {currentStep > 1 ? '✓' : '1'}
                    </div>
                    <div>
                      <span className="text-xs font-bold text-[#003399] block">Step 1</span>
                      <span className="text-xs text-[#556070]">Delegate Particulars</span>
                    </div>
                  </div>

                  <div className="w-16 h-0.5 bg-[#E5DCCB]" />

                  <div className="flex items-center gap-3">
                    <div className={`w-8 h-8 rounded-full flex items-center justify-center font-bold text-xs ${
                      currentStep === 2 ? 'bg-[#003399] text-white' : 'bg-[#FAF5ED] text-[#556070] border border-[#E5DCCB]'
                    }`}>
                      2
                    </div>
                    <div>
                      <span className="text-xs font-bold text-[#182230] block">Step 2</span>
                      <span className="text-xs text-[#556070]">Payment & Proof</span>
                    </div>
                  </div>

                  <div className="w-16 h-0.5 bg-[#E5DCCB]" />

                  <div className="flex items-center gap-3 opacity-60">
                    <div className="w-8 h-8 rounded-full bg-[#FAF5ED] text-[#556070] border border-[#E5DCCB] flex items-center justify-center font-bold text-xs">
                      3
                    </div>
                    <div>
                      <span className="text-xs font-bold text-[#556070] block">Step 3</span>
                      <span className="text-xs text-[#556070]">Receipt</span>
                    </div>
                  </div>
                </div>
              )}

              {/* STEP 1: FORM */}
              {currentStep === 1 && (
                <form onSubmit={handleStep1Next} className="space-y-6">
                  
                  {/* Category Selection */}
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <label className="block text-xs uppercase font-bold tracking-wider text-[#182230]">
                        1. Select Registration Category *
                      </label>
                      <span className="text-[10.5px] font-bold text-[#D49B00] bg-[#D49B00]/10 border border-[#D49B00]/30 px-2.5 py-0.5 rounded-full">
                        🟢 {SLAB_LABELS[activeSlab].banner}
                      </span>
                    </div>

                    <div className={availableCategories.length > 3 ? 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3' : 'grid grid-cols-1 sm:grid-cols-3 gap-3'}>
                      {availableCategories.map((c) => {
                        const displayFee = c.slabs?.[activeSlab] ?? c.fee;
                        return (
                          <div
                            key={c.id}
                            onClick={() => setFormData(prev => ({ ...prev, category: c.name }))}
                            className={`relative overflow-hidden p-4 rounded-xl border-2 cursor-pointer transition-all flex flex-col justify-between ${
                              formData.category === c.name
                                ? 'border-[#003399] bg-[#EBF1FA]/80 shadow-xs ring-1 ring-[#003399]'
                                : 'border-[#E5DCCB] hover:border-[#003399] bg-[#FFFDF9]'
                            }`}
                          >
                            <div>
                              <div className="flex items-center justify-between mb-2">
                                <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-[#003399]/10 text-[#003399]">
                                  {c.badge}
                                </span>
                                <span className="font-manrope font-extrabold text-base text-[#003399]">
                                  ₹{displayFee.toLocaleString('en-IN')}
                                </span>
                              </div>
                              <span className="text-sm font-bold text-[#182230] block">{c.name}</span>
                              <span className="text-[11px] text-[#556070] mt-1 block leading-snug">{c.description}</span>
                            </div>
                            <span className="text-[9.5px] text-[#556070] mt-2 block font-medium">
                              {c.id === 'live-test-10' ? 'Exact ₹10 total (no GST)' : '+ 18% GST at checkout'}
                            </span>
                          </div>
                        );
                      })}
                    </div>

                    {/* 2. Speciality Drop-Down (Official Organizing Directive) */}
                    <div className="pt-2 space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label htmlFor="specialitySelect" className="block text-xs uppercase font-bold tracking-wider text-[#182230]">
                          Speciality: *
                        </label>
                        <span className="text-[10.5px] font-semibold text-[#003399] bg-[#EBF1FA] px-2.5 py-0.5 rounded-full border border-[#003399]/20">
                          {formData.speciality === 'Neurosurgery' ? 'Eligible for Handson Neurosurgery' : 'Dedicated Neurology Plenaries'}
                        </span>
                      </div>
                      <select
                        id="specialitySelect"
                        name="speciality"
                        value={formData.speciality}
                        onChange={(e) => {
                          const val = e.target.value;
                          setFormData(prev => ({
                            ...prev,
                            speciality: val,
                            includeWorkshop: val === 'Neurology' ? false : prev.includeWorkshop
                          }));
                        }}
                        className="w-full p-3.5 rounded-xl border-2 border-[#003399]/30 focus:border-[#003399] bg-[#FFFDF9] text-sm font-bold text-[#182230] focus:outline-none focus:ring-2 focus:ring-[#003399]/20 transition-all cursor-pointer shadow-xs"
                      >
                        <option value="Neurosurgery">Neurosurgery</option>
                        <option value="Neurology">Neurology</option>
                      </select>
                    </div>

                    {/* Pre-Conference Workshop Option (Available exclusively for Neurosurgery) */}
                    {formData.speciality === 'Neurosurgery' && formData.category !== 'Accompanying Person' && formData.category !== LIVE_TEST_CATEGORY_CARD.name && (
                      <div 
                        onClick={() => setFormData(prev => ({ ...prev, includeWorkshop: !prev.includeWorkshop }))}
                        className={`p-4 rounded-xl border-2 cursor-pointer transition-all flex items-center justify-between mt-3 ${
                          formData.includeWorkshop 
                            ? 'border-[#D49B00] bg-[#FFF8E7] shadow-xs' 
                            : 'border-[#E5DCCB] hover:border-[#003399] bg-[#FFFDF9]'
                        }`}
                      >
                        <div className="flex items-start gap-3">
                          <input
                            type="checkbox"
                            id="workshopAddon"
                            checked={formData.includeWorkshop}
                            onChange={(e) => setFormData(prev => ({ ...prev, includeWorkshop: e.target.checked }))}
                            className="w-4 h-4 text-[#003399] rounded mt-0.5 cursor-pointer accent-[#003399]"
                          />
                          <div>
                            <label htmlFor="workshopAddon" className="block text-xs font-bold text-[#182230] cursor-pointer">
                              Handson Neurosurgery (+ ₹6,000 + 18% GST)
                            </label>
                            <span className="block text-[11px] text-[#556070] mt-0.5">
                              Pre-Conference masterclass in surgical corridors, neuro-navigation & cranial/spinal access (12 March 2027).
                            </span>
                          </div>
                        </div>
                        <div className="text-right flex-shrink-0 ml-3">
                          <span className="font-manrope font-extrabold text-sm text-[#D49B00] block">
                            + ₹6,000
                          </span>
                          <span className="text-[9.5px] uppercase font-bold tracking-wider text-[#556070] block">
                            Workshop (+ 18% GST)
                          </span>
                        </div>
                      </div>
                    )}

                    {/* Neurology Category: Willing to attend Neurology CME Dropdown (12th March 2027) */}
                    {formData.speciality === 'Neurology' && formData.category !== 'Accompanying Person' && (
                      <div className="p-4 rounded-xl border-2 border-[#003399]/30 bg-[#FFFDF9] space-y-2 mt-3 shadow-xs">
                        <div className="flex items-center justify-between">
                          <label htmlFor="attendNeurologyCme" className="block text-xs uppercase font-bold tracking-wider text-[#182230]">
                            Willing to attend Neurology CME (12th March 2027) *
                          </label>
                          <span className="text-[10.5px] font-bold text-[#003399] bg-[#EBF1FA] px-2.5 py-0.5 rounded-full border border-[#003399]/20">
                            Included in Registration
                          </span>
                        </div>
                        <select
                          id="attendNeurologyCme"
                          name="attendNeurologyCme"
                          value={formData.attendNeurologyCme || 'Yes'}
                          onChange={handleInputChange}
                          className="w-full p-3.5 rounded-xl border-2 border-[#003399]/30 focus:border-[#003399] bg-white text-sm font-bold text-[#182230] focus:outline-none focus:ring-2 focus:ring-[#003399]/20 transition-all cursor-pointer shadow-2xs"
                        >
                          <option value="Yes">Yes</option>
                          <option value="No">No</option>
                        </select>
                        <span className="block text-[11px] text-[#556070] mt-0.5">
                          Dedicated full-day academic CME in clinical stroke protocols, EEG/EMG masterclasses, and case presentations on 12th March 2027.
                        </span>
                      </div>
                    )}

                    {/* Live Tariff Summary Banner with 18% GST Computation */}
                    <div className="p-4 bg-[#FAF5ED] border border-[#E5DCCB] rounded-xl space-y-2 text-xs text-[#182230]">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#E5DCCB] pb-2">
                        <span>
                          Slab: <strong>Early Bird</strong> · {formData.category} (₹{(formData.baseFee || 0).toLocaleString('en-IN')})
                          {formData.includeWorkshop ? ` + Neurosurgery Workshop (₹${(formData.workshopFee || 6000).toLocaleString('en-IN')})` : ''}
                        </span>
                        <span className="text-[#556070]">
                          Taxable Subtotal: <strong className="font-manrope font-bold text-[#182230]">₹{(formData.subtotalFee || 0).toLocaleString('en-IN')}</strong>
                          <span className="text-[11px] text-[#556070] ml-1.5">+ 18% GST (₹{(formData.gstFee || 0).toLocaleString('en-IN')})</span>
                        </span>
                      </div>

                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1">
                        <div className="text-[11px] text-[#556070]">
                          <span className="font-bold text-red-700 block">*Above registration fee are excluding of 18% GST</span>
                          <span className="text-[10.5px]">Exact remittance payable at checkout is displayed on the payment step.</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-[#556070] text-xs">Total Exact Payable:</span>
                          <strong className="font-manrope text-xl text-[#003399] font-extrabold">₹{formData.fee.toLocaleString('en-IN')}/-</strong>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Personal & Clinical Details */}
                  <div className="pt-4 border-t border-[#E5DCCB] space-y-4">
                    <h3 className="text-xs uppercase font-bold tracking-wider text-[#182230]">
                      Delegate Details
                    </h3>

                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                      <div>
                        <label className="block text-xs text-[#556070] mb-1">Title</label>
                        <select
                          name="title"
                          value={formData.title}
                          onChange={handleInputChange}
                          className="w-full p-2.5 rounded-lg border border-[#E5DCCB] text-xs bg-[#FAF5ED] text-[#182230] focus:outline-none focus:ring-2 focus:ring-[#003399]/20 focus:border-[#003399] transition-all"
                        >
                          <option>Dr.</option>
                          <option>Prof.</option>
                          <option>Mr.</option>
                          <option>Ms.</option>
                        </select>
                      </div>

                      <div className="sm:col-span-3">
                        <label className="block text-xs text-[#556070] mb-1">First Name *</label>
                        <input
                          type="text"
                          required
                          name="firstName"
                          value={formData.firstName}
                          onChange={handleInputChange}
                          placeholder="e.g. Ramesh"
                          className="w-full p-2.5 rounded-lg border border-[#E5DCCB] text-xs bg-[#FAF5ED] text-[#182230] focus:outline-none focus:ring-2 focus:ring-[#003399]/20 focus:border-[#003399] transition-all"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs text-[#556070] mb-1">Last Name / Surname</label>
                        <input
                          type="text"
                          name="lastName"
                          value={formData.lastName}
                          onChange={handleInputChange}
                          placeholder="e.g. Rao"
                          className="w-full p-2.5 rounded-lg border border-[#E5DCCB] text-xs bg-[#FAF5ED] text-[#182230] focus:outline-none focus:ring-2 focus:ring-[#003399]/20 focus:border-[#003399] transition-all"
                        />
                      </div>

                      <div>
                        <label className="block text-xs text-[#556070] mb-1">Gender</label>
                        <select
                          name="gender"
                          value={formData.gender}
                          onChange={handleInputChange}
                          className="w-full p-2.5 rounded-lg border border-[#E5DCCB] text-xs bg-[#FAF5ED] text-[#182230] focus:outline-none focus:ring-2 focus:ring-[#003399]/20 focus:border-[#003399] transition-all"
                        >
                          <option>Male</option>
                          <option>Female</option>
                          <option>Other</option>
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs text-[#556070] mb-1">Designation</label>
                        <input
                          type="text"
                          name="designation"
                          value={formData.designation}
                          onChange={handleInputChange}
                          placeholder="e.g. Consultant Neurosurgeon / Senior Resident"
                          className="w-full p-2.5 rounded-lg border border-[#E5DCCB] text-xs bg-[#FAF5ED] text-[#182230] focus:outline-none focus:ring-2 focus:ring-[#003399]/20 focus:border-[#003399] transition-all"
                        />
                      </div>

                      <div>
                        <label className="block text-xs text-[#556070] mb-1">Medical Council Registration No.</label>
                        <input
                          type="text"
                          name="medicalCouncilNo"
                          value={formData.medicalCouncilNo}
                          onChange={handleInputChange}
                          placeholder="e.g. TSMC-54321"
                          className="w-full p-2.5 rounded-lg border border-[#E5DCCB] text-xs bg-[#FAF5ED] text-[#182230] focus:outline-none focus:ring-2 focus:ring-[#003399]/20 focus:border-[#003399] transition-all"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs text-[#556070] mb-1">Hospital / Medical College / Institute *</label>
                      <input
                        type="text"
                        required
                        name="hospital"
                        value={formData.hospital}
                        onChange={handleInputChange}
                        placeholder="e.g. Nizam's Institute of Medical Sciences (NIMS), Hyderabad"
                        className="w-full p-2.5 rounded-lg border border-[#E5DCCB] text-xs bg-[#FAF5ED] text-[#182230] focus:outline-none focus:ring-2 focus:ring-[#003399]/20 focus:border-[#003399] transition-all"
                      />
                    </div>
                  </div>

                  {/* Contact Details */}
                  <div className="pt-4 border-t border-[#E5DCCB] space-y-4">
                    <h3 className="text-xs uppercase font-bold tracking-wider text-[#182230]">
                      Contact Coordinates
                    </h3>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs text-[#556070] mb-1">Mobile / WhatsApp Number *</label>
                        <input
                          type="tel"
                          required
                          name="mobile"
                          value={formData.mobile}
                          onChange={handleInputChange}
                          placeholder="9849012345"
                          className="w-full p-2.5 rounded-lg border border-[#E5DCCB] text-xs bg-[#FAF5ED] text-[#182230] focus:outline-none focus:ring-2 focus:ring-[#003399]/20 focus:border-[#003399] transition-all"
                        />
                      </div>

                      <div>
                        <label className="block text-xs text-[#556070] mb-1">Email Address *</label>
                        <input
                          type="email"
                          required
                          name="email"
                          value={formData.email}
                          onChange={handleInputChange}
                          placeholder="doctor@hospital.org"
                          className="w-full p-2.5 rounded-lg border border-[#E5DCCB] text-xs bg-[#FAF5ED] text-[#182230] focus:outline-none focus:ring-2 focus:ring-[#003399]/20 focus:border-[#003399] transition-all"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      <div>
                        <label className="block text-xs text-[#556070] mb-1">City</label>
                        <input
                          type="text"
                          name="city"
                          value={formData.city}
                          onChange={handleInputChange}
                          className="w-full p-2.5 rounded-lg border border-[#E5DCCB] text-xs bg-[#FAF5ED] text-[#182230] focus:outline-none focus:ring-2 focus:ring-[#003399]/20 focus:border-[#003399] transition-all"
                        />
                      </div>

                      <div>
                        <label className="block text-xs text-[#556070] mb-1">State</label>
                        <input
                          type="text"
                          name="state"
                          value={formData.state}
                          onChange={handleInputChange}
                          className="w-full p-2.5 rounded-lg border border-[#E5DCCB] text-xs bg-[#FAF5ED] text-[#182230] focus:outline-none focus:ring-2 focus:ring-[#003399]/20 focus:border-[#003399] transition-all"
                        />
                      </div>

                      <div>
                        <label className="block text-xs text-[#556070] mb-1">PIN Code</label>
                        <input
                          type="text"
                          name="pinCode"
                          value={formData.pinCode}
                          onChange={handleInputChange}
                          placeholder="500016"
                          className="w-full p-2.5 rounded-lg border border-[#E5DCCB] text-xs bg-[#FAF5ED] text-[#182230] focus:outline-none focus:ring-2 focus:ring-[#003399]/20 focus:border-[#003399] transition-all"
                        />
                      </div>
                    </div>
                  </div>

                  {errorMessage && (
                    <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-xs flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 flex-shrink-0" />
                      <span>{errorMessage}</span>
                    </div>
                  )}

                  <div className="p-3.5 rounded-xl bg-[#FAF5ED] border border-[#E5DCCB]">
                    <label className="flex items-start gap-2.5 cursor-pointer text-xs text-[#182230] leading-relaxed">
                      <input
                        type="checkbox"
                        checked={termsAccepted}
                        onChange={(e) => setTermsAccepted(e.target.checked)}
                        className="mt-0.5 w-4 h-4 accent-[#003399] rounded cursor-pointer flex-shrink-0"
                        required
                      />
                      <span>
                        I confirm that the delegate details submitted above are accurate and I agree to the TNSCON 2027{' '}
                        <Link to="/terms-conditions" target="_blank" className="text-[#003399] font-semibold underline hover:text-[#D49B00]">
                          Terms &amp; Conditions and Cancellation/Refund Policy
                        </Link>{' '}
                        and{' '}
                        <Link to="/privacy-policy" target="_blank" className="text-[#003399] font-semibold underline hover:text-[#D49B00]">
                          Privacy Policy
                        </Link>.
                      </span>
                    </label>
                  </div>

                  <div className="pt-4 border-t border-[#E5DCCB]">
                    <button
                      type="submit"
                      className="w-full py-3.5 rounded-xl bg-[#003399] hover:bg-[#002266] text-white font-bold text-sm shadow-md transition-colors flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <span>Proceed to Online Payment (Razorpay)</span>
                      <ArrowRight className="w-4 h-4 text-[#FFCC00]" />
                    </button>
                  </div>

                </form>
              )}

              {/* STEP 2: RAZORPAY ONLINE CHECKOUT */}
              {currentStep === 2 && (
                <form onSubmit={handleRazorpayCheckout} className="space-y-6">
                  
                  {/* Summary Bar with Exact Figure & 18% GST Breakdown */}
                  <div className="p-5 rounded-2xl bg-[#EBF1FA] border-2 border-[#003399]/30 space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#003399]/20 pb-3">
                      <div>
                        <span className="text-[11px] uppercase tracking-wider font-bold text-[#003399] block">
                          Registration Particulars
                        </span>
                        <strong className="text-base text-[#182230] font-bold block">
                          {formData.category} Registration ({SLAB_LABELS[activeSlab].short}) • {formData.speciality}
                        </strong>
                        {formData.includeWorkshop && (
                          <span className="text-xs text-[#D49B00] font-semibold block mt-0.5">
                            + Hands-on Neurosurgery Workshop Included (12 March 2027)
                          </span>
                        )}
                        {formData.speciality === 'Neurology' && formData.category !== 'Accompanying Person' && (
                          <span className="text-xs text-[#003399] font-semibold block mt-0.5">
                            • Willing to attend Neurology CME (12th March 2027): <strong>{formData.attendNeurologyCme || 'Yes'}</strong>
                          </span>
                        )}
                      </div>
                      <div className="text-left sm:text-right">
                        <span className="text-[11px] uppercase tracking-wider font-bold text-[#556070] block">
                          Exact Net Payable:
                        </span>
                        <strong className="font-manrope text-2xl text-[#003399] font-extrabold">
                          ₹{formData.fee.toLocaleString('en-IN')}/-
                        </strong>
                        <span className="text-[10px] text-emerald-700 font-semibold block">
                          (Inclusive of 18% GST)
                        </span>
                      </div>
                    </div>

                    {/* Exact Breakdown Table */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                      <div className="bg-[#FFFDF9] p-3 rounded-xl border border-[#E5DCCB]">
                        <span className="text-[#556070] block text-[10px] uppercase font-bold">Base Tariff</span>
                        <strong className="text-[#182230] font-manrope text-sm font-bold">
                          ₹{(formData.baseFee || 0).toLocaleString('en-IN')}
                        </strong>
                      </div>
                      <div className="bg-[#FFFDF9] p-3 rounded-xl border border-[#E5DCCB]">
                        <span className="text-[#556070] block text-[10px] uppercase font-bold">Workshop</span>
                        <strong className="text-[#182230] font-manrope text-sm font-bold">
                          {formData.includeWorkshop ? `₹${(formData.workshopFee || 6000).toLocaleString('en-IN')}` : '₹0'}
                        </strong>
                      </div>
                      <div className="bg-[#FFFDF9] p-3 rounded-xl border border-[#E5DCCB]">
                        <span className="text-[#556070] block text-[10px] uppercase font-bold">GST (18%)</span>
                        <strong className="text-[#003399] font-manrope text-sm font-bold">
                          + ₹{(formData.gstFee || 0).toLocaleString('en-IN')}
                        </strong>
                      </div>
                      <div className="bg-[#003399] text-white p-3 rounded-xl border border-[#003399]">
                        <span className="text-white/80 block text-[10px] uppercase font-bold">Total Payable</span>
                        <strong className="text-[#FFCC00] font-manrope text-sm font-bold">
                          ₹{formData.fee.toLocaleString('en-IN')}/-
                        </strong>
                      </div>
                    </div>
                  </div>

                  {/* Pending / Cancelled / Failed Notice Banner */}
                  {paymentNotice && (
                    <div
                      className={`p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs ${
                        paymentNotice.type === 'error'
                          ? 'bg-red-50 border-red-200 text-red-800'
                          : paymentNotice.type === 'warning'
                          ? 'bg-amber-50 border-amber-200 text-amber-900'
                          : 'bg-[#EBF1FA] border-[#003399]/30 text-[#003399]'
                      }`}
                    >
                      <div className="flex items-start gap-2.5">
                        {paymentNotice.type === 'error' ? (
                          <XCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                        ) : (
                          <Clock className="w-4 h-4 flex-shrink-0 mt-0.5" />
                        )}
                        <div>
                          <strong className="block font-bold">{paymentNotice.title}</strong>
                          <span className="block mt-0.5 leading-relaxed">{paymentNotice.message}</span>
                        </div>
                      </div>
                      {pendingSession && (
                        <button
                          type="button"
                          onClick={handleCheckPendingStatus}
                          disabled={isSubmitting}
                          className="px-3 py-2 rounded-lg bg-white border border-current font-bold text-[11px] flex items-center gap-1.5 flex-shrink-0 hover:opacity-90 cursor-pointer"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${isSubmitting ? 'animate-spin' : ''}`} />
                          <span>Check Payment Status</span>
                        </button>
                      )}
                    </div>
                  )}

                  {/* Razorpay Checkout Details Card */}
                  <div className="p-5 sm:p-6 rounded-2xl bg-[#FAF5ED] border border-[#E5DCCB] space-y-4">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#E5DCCB] pb-3">
                      <div className="flex items-center gap-2.5">
                        <div className="w-10 h-10 rounded-xl bg-[#003399] text-[#FFCC00] flex items-center justify-center flex-shrink-0">
                          <CreditCard className="w-5 h-5" />
                        </div>
                        <div>
                          <h4 className="font-bold text-sm text-[#182230]">
                            Secure Online Payment via Razorpay
                          </h4>
                          <p className="text-[11px] text-[#556070]">
                            Supports UPI (GPay, PhonePe, Paytm), Credit &amp; Debit Cards, Netbanking, and Wallets
                          </p>
                        </div>
                      </div>
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 text-[10.5px] font-bold self-start sm:self-center">
                        <ShieldCheck className="w-3.5 h-3.5" />
                        256-bit Encrypted
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                      <div className="bg-[#FFFDF9] p-3.5 rounded-xl border border-[#E5DCCB]">
                        <span className="text-[#556070] block text-[11px]">Delegate</span>
                        <strong className="text-[#182230]">
                          {formData.title} {formData.firstName} {formData.lastName}
                        </strong>
                        <span className="block text-[11px] text-[#556070] mt-0.5">
                          {formData.email} • {formData.mobile}
                        </span>
                      </div>
                      <div className="bg-[#FFFDF9] p-3.5 rounded-xl border border-[#E5DCCB]">
                        <span className="text-[#556070] block text-[11px]">Order Verification</span>
                        <strong className="text-[#003399]">
                          Instant Digital Receipt &amp; Confirmation
                        </strong>
                        <span className="block text-[11px] text-[#556070] mt-0.5">
                          {pendingSession
                            ? `Saved Registration ID: ${pendingSession.registrationId} (${pendingSession.paymentStatus})`
                            : 'Registration ID generated before checkout opens'}
                        </span>
                      </div>
                    </div>
                  </div>

                  {errorMessage && (
                    <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-700 text-xs flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 flex-shrink-0" />
                      <span>{errorMessage}</span>
                    </div>
                  )}

                  <div className="flex flex-col sm:flex-row gap-3 pt-4 border-t border-[#E5DCCB]">
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => {
                        setErrorMessage('');
                        setCurrentStep(1);
                      }}
                      className="py-3 px-5 rounded-xl border border-[#E5DCCB] text-[#556070] text-xs font-semibold hover:bg-[#FAF5ED] disabled:opacity-50 cursor-pointer"
                    >
                      Back to Step 1
                    </button>
                    <button
                      type="submit"
                      disabled={isSubmitting}
                      className="flex-1 py-3.5 px-6 rounded-xl bg-[#003399] hover:bg-[#002266] disabled:bg-[#003399]/60 text-white font-bold text-sm shadow-md transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed"
                    >
                      {isSubmitting ? (
                        <>
                          <Loader2 className="w-4 h-4 text-[#FFCC00] animate-spin" />
                          <span>
                            {paymentStage === 'creating_order'
                              ? 'Preparing Secure Order...'
                              : paymentStage === 'checkout_open'
                              ? 'Awaiting Razorpay Checkout...'
                              : 'Verifying Payment with Razorpay...'}
                          </span>
                        </>
                      ) : (
                        <>
                          <ShieldCheck className="w-4 h-4 text-[#FFCC00]" />
                          <span>
                            {pendingSession
                              ? `Retry Payment ₹${formData.fee.toLocaleString('en-IN')}/- via Razorpay`
                              : `Pay ₹${formData.fee.toLocaleString('en-IN')}/- via Razorpay`}
                          </span>
                        </>
                      )}
                    </button>
                  </div>

                </form>
              )}

              {/* STEP 3: PAYMENT SUCCESS & RECEIPT DOWNLOAD */}
              {currentStep === 3 && completedRegistration && (
                <div className="text-center py-8 space-y-6">
                  <div className="w-16 h-16 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center mx-auto ring-8 ring-emerald-50">
                    <CheckCircle2 className="w-10 h-10" />
                  </div>

                  <div className="space-y-1">
                    <span className="text-xs font-bold text-emerald-700 uppercase tracking-wider">
                      Payment Verified &amp; Confirmed
                    </span>
                    <h2 className="font-serif text-3xl font-bold text-[#003399]">
                      Welcome to TNSCON 2027!
                    </h2>
                    <p className="text-xs text-[#556070] max-w-md mx-auto">
                      Your registration and payment have been verified. A confirmation email with your receipt details has been sent to{' '}
                      <strong>{completedRegistration.email || formData.email || 'your registered email'}</strong>.
                    </p>
                  </div>

                  {/* Summary Card */}
                  <div className="p-6 rounded-2xl bg-[#EBF1FA] border border-[#D49B00] max-w-md mx-auto text-left space-y-3">
                    <div className="flex items-center justify-between border-b border-[#E5DCCB] pb-2">
                      <span className="text-xs text-[#556070]">Registration ID:</span>
                      <strong className="text-base text-[#003399] font-manrope font-bold">
                        {completedRegistration.registrationId}
                      </strong>
                    </div>

                    <div className="flex items-center justify-between border-b border-[#E5DCCB] pb-2">
                      <span className="text-xs text-[#556070]">Delegate Name:</span>
                      <span className="text-xs font-bold text-[#182230]">
                        {completedRegistration.name || `${formData.title} ${formData.firstName} ${formData.lastName}`}
                      </span>
                    </div>

                    <div className="flex items-center justify-between border-b border-[#E5DCCB] pb-2">
                      <span className="text-xs text-[#556070]">Category &amp; Speciality:</span>
                      <span className="text-xs font-semibold text-[#003399]">
                        {completedRegistration.category} ({completedRegistration.speciality || formData.speciality})
                      </span>
                    </div>

                    {(completedRegistration.speciality || formData.speciality) === 'Neurology' && (
                      <div className="flex items-center justify-between border-b border-[#E5DCCB] pb-2">
                        <span className="text-xs text-[#556070]">Neurology CME (12 March):</span>
                        <span className={`text-xs font-bold ${(completedRegistration.attendNeurologyCme || formData.attendNeurologyCme) === 'No' ? 'text-rose-600' : 'text-emerald-700'}`}>
                          {(completedRegistration.attendNeurologyCme || formData.attendNeurologyCme) === 'No' ? 'No (Not Attending)' : 'Yes (Attending)'}
                        </span>
                      </div>
                    )}

                    <div className="flex items-center justify-between border-b border-[#E5DCCB] pb-2">
                      <span className="text-xs text-[#556070]">Payment Reference:</span>
                      <span className="text-xs font-manrope font-semibold text-[#182230]">
                        {completedRegistration.razorpayPaymentId || completedRegistration.transactionId}
                      </span>
                    </div>

                    {completedRegistration.razorpayOrderId && (
                      <div className="flex items-center justify-between border-b border-[#E5DCCB] pb-2">
                        <span className="text-xs text-[#556070]">Razorpay Order ID:</span>
                        <span className="text-xs font-manrope text-[#182230]">
                          {completedRegistration.razorpayOrderId}
                        </span>
                      </div>
                    )}

                    {completedRegistration.paymentMethod && (
                      <div className="flex items-center justify-between border-b border-[#E5DCCB] pb-2">
                        <span className="text-xs text-[#556070]">Payment Method:</span>
                        <span className="text-xs font-semibold uppercase text-[#182230]">
                          {completedRegistration.paymentMethod}
                        </span>
                      </div>
                    )}

                    <div className="flex items-center justify-between border-b border-[#E5DCCB] pb-2">
                      <span className="text-xs text-[#556070]">Amount Paid:</span>
                      <span className="text-xs font-manrope font-extrabold text-[#003399]">
                        ₹{(completedRegistration.fee || formData.fee).toLocaleString('en-IN')}/- (incl. 18% GST)
                      </span>
                    </div>

                    <div className="flex items-center justify-between">
                      <span className="text-xs text-[#556070]">Payment Status:</span>
                      <span className={`text-xs font-bold px-2.5 py-0.5 rounded ${
                        completedRegistration.paymentStatus === 'Paid' || completedRegistration.paymentStatus === 'Verified'
                          ? 'text-emerald-800 bg-emerald-100'
                          : 'text-amber-700 bg-amber-100'
                      }`}>
                        {completedRegistration.paymentStatus === 'Paid' ? 'PAID' : completedRegistration.paymentStatus}
                      </span>
                    </div>
                  </div>

                  {/* Download Action Buttons */}
                  <div className="flex flex-col sm:flex-row items-center justify-center gap-4 pt-2">
                    <button
                      onClick={handleDownloadPDF}
                      className="w-full sm:w-auto px-6 py-3.5 rounded-xl bg-[#003399] hover:bg-[#002266] text-white font-bold text-xs shadow-lg flex items-center justify-center gap-2 cursor-pointer transition-all"
                    >
                      <Download className="w-4 h-4 text-[#FFCC00]" />
                      <span>Download Official Payment Receipt (PDF)</span>
                    </button>

                    <button
                      onClick={() => {
                        try {
                          sessionStorage.removeItem(PENDING_PAYMENT_STORAGE_KEY);
                        } catch {}
                        setCurrentStep(1);
                        setCompletedRegistration(null);
                        setPendingSession(null);
                        setPaymentNotice(null);
                        navigate('/registration', { replace: true });
                        setFormData({
                          title: 'Dr.',
                          firstName: '',
                          lastName: '',
                          gender: 'Male',
                          designation: 'Consultant',
                          qualification: '',
                          medicalCouncilNo: '',
                          hospital: '',
                          address: '',
                          city: 'Hyderabad',
                          state: 'Telangana',
                          pinCode: '',
                          mobile: '',
                          email: '',
                          category: registrationCategories[0].name,
                          speciality: 'Neurosurgery',
                          attendNeurologyCme: 'Yes',
                          fee: (registrationCategories[0].slabs?.[activeSlab] ?? registrationCategories[0].fee) + Math.round((registrationCategories[0].slabs?.[activeSlab] ?? registrationCategories[0].fee) * 0.18),
                          baseFee: registrationCategories[0].slabs?.[activeSlab] ?? registrationCategories[0].fee,
                          workshopFee: 0,
                          subtotalFee: registrationCategories[0].slabs?.[activeSlab] ?? registrationCategories[0].fee,
                          gstFee: Math.round((registrationCategories[0].slabs?.[activeSlab] ?? registrationCategories[0].fee) * 0.18),
                          includeWorkshop: false,
                          transactionId: '',
                          paymentScreenshot: null
                        });
                      }}
                      className="w-full sm:w-auto px-5 py-3.5 rounded-xl border border-[#E5DCCB] text-[#182230] font-semibold text-xs hover:bg-[#FAF5ED] cursor-pointer"
                    >
                      Register Another Delegate
                    </button>
                  </div>

                </div>
              )}

            </div>
          )}

          {/* TAB 2: FEES TABLE */}
          {activeTab === 'fees' && (
            <div className="max-w-4xl mx-auto space-y-8">
              
              {/* Official Registration Tariff Matrix (CSV Grid Uploaded) */}
              <div className="bg-[#FFFDF9] rounded-2xl border border-[#E5DCCB] shadow-sm overflow-hidden text-left">
                <div className="p-6 bg-[#001A4D] text-white flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/10 text-[#FFCC00] text-xs font-semibold mb-2">
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>Official Conference Tariffs</span>
                    </div>
                    <h3 className="font-serif text-2xl font-bold text-white tracking-tight">
                      TNSCON 2027 Registration Grid
                    </h3>
                    <p className="text-[#FAF5ED]/75 text-xs mt-1">
                      Certified conference tariff structure for the 11th Annual Conference of the Telangana Neurosciences Society.
                    </p>
                  </div>
                  <div className="bg-[#D49B00]/20 border border-[#D49B00]/40 px-3.5 py-2 rounded-xl text-xs text-white flex-shrink-0">
                    <span className="block text-[10px] uppercase font-bold text-[#FFCC00]">Current Active Slab</span>
                    <strong className="font-bold text-sm block">Early Bird Tariff</strong>
                  </div>
                </div>

                {/* The Tariff Grid Table */}
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs sm:text-sm">
                    <thead>
                      <tr className="bg-[#FAF5ED] border-b border-[#E5DCCB] text-[#182230]">
                        <th className="py-4 px-6 font-bold uppercase tracking-wider text-xs">
                          Category
                        </th>
                        <th className="py-4 px-6 font-bold uppercase tracking-wider text-xs bg-[#EBF1FA] border-x border-[#E5DCCB] text-[#003399]">
                          <div className="flex items-center gap-1.5">
                            <span>Early Bird</span>
                            <span className="px-1.5 py-0.5 rounded text-[9.5px] font-extrabold bg-[#D49B00] text-[#001A4D]">
                              ACTIVE
                            </span>
                          </div>
                          <span className="block text-[11px] font-normal text-[#556070] lowercase mt-0.5">
                            till 15th jan
                          </span>
                        </th>
                        <th className="py-4 px-6 font-bold uppercase tracking-wider text-xs text-[#182230]">
                          Regular
                          <span className="block text-[11px] font-normal text-[#556070] lowercase mt-0.5">
                            till 25th feb
                          </span>
                        </th>
                        <th className="py-4 px-6 font-bold uppercase tracking-wider text-xs text-[#182230]">
                          Spot
                          <span className="block text-[11px] font-normal text-[#556070] lowercase mt-0.5">
                            from 26th feb
                          </span>
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E5DCCB]">
                      {registrationTariffGrid.rows.map((row) => (
                        <tr key={row.category} className="hover:bg-[#FAF5ED]/60 transition-colors">
                          <td className="py-4 px-6 font-bold text-[#182230] flex items-center gap-2">
                            <span>{row.category}</span>
                            {row.category === 'Hands-on Workshop' && (
                              <span className="text-[9.5px] uppercase font-bold px-1.5 py-0.5 rounded bg-[#D49B00]/15 text-[#8B6508]">
                                Neurosurgery
                              </span>
                            )}
                          </td>
                          <td className="py-4 px-6 font-manrope font-extrabold text-base text-[#003399] bg-[#EBF1FA]/60 border-x border-[#E5DCCB]">
                            ₹{row.earlyBird.toLocaleString('en-IN')}
                          </td>
                          <td className="py-4 px-6 font-manrope font-bold text-sm text-[#556070]">
                            ₹{row.regular.toLocaleString('en-IN')}
                          </td>
                          <td className="py-4 px-6 font-manrope font-bold text-sm text-[#556070]">
                            ₹{row.spot.toLocaleString('en-IN')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Mandatory GST Note Below Table */}
                <div className="p-4 bg-[#FFF8E7] border-t-2 border-[#D49B00] text-xs text-[#182230] space-y-1">
                  <div className="flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 text-[#D49B00] flex-shrink-0" />
                    <strong className="text-sm text-red-700 font-bold">
                      *Above registration fee are excluding of 18% GST
                    </strong>
                  </div>
                  <p className="text-[11.5px] text-[#556070] pl-6">
                    An 18% Goods & Services Tax (GST) will be calculated and added to the final payable remittance at checkout. Delegates will view the complete itemized breakdown and exact payable figure prior to payment.
                  </p>
                </div>
              </div>

              {/* Category Detail Cards with Feature List */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                {registrationCategories.map((c) => (
                  <div
                    key={c.id}
                    className="relative overflow-hidden bg-[#FFFDF9] p-6 rounded-2xl border border-[#E5DCCB] shadow-sm flex flex-col justify-between hover:border-[#003399] transition-all text-left"
                  >
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-[#003399]/10 text-[#003399]">
                          {c.badge}
                        </span>
                        <span className="text-xl font-manrope font-extrabold text-[#003399]">
                          ₹{c.fee.toLocaleString('en-IN')}
                        </span>
                      </div>
                      <h3 className="font-serif text-lg font-bold text-[#182230] mb-1">
                        {c.name}
                      </h3>
                      <p className="text-xs text-[#556070] mb-4 leading-relaxed">
                        {c.description}
                      </p>

                      <ul className="space-y-2 text-xs text-[#182230] border-t border-[#E5DCCB] pt-4">
                        {c.features.map((f, i) => (
                          <li key={i} className="flex items-start gap-2">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 flex-shrink-0 mt-0.5" />
                            <span>{f}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <InteractiveHoverButton
                      onClick={() => {
                        setFormData(prev => ({ ...prev, category: c.name, fee: c.fee }));
                        setActiveTab('register');
                      }}
                      text={`Register as ${c.name}`}
                      variant="blue"
                      className="mt-6 w-full py-2.5 text-xs font-bold"
                    />
                  </div>
                ))}
              </div>

            </div>
          )}

          {/* TAB 3: STATUS LOOKUP */}
          {activeTab === 'lookup' && (
            <div className="max-w-2xl mx-auto bg-[#FFFDF9] p-8 rounded-2xl border border-[#E5DCCB] shadow-sm text-left space-y-6">
              <div>
                <span className="text-xs uppercase tracking-widest font-bold text-[#003399]">
                  Check Payment & Verification Status
                </span>
                <h2 className="font-serif text-2xl font-bold text-[#182230] mt-1">
                  Delegate Pass Verification Lookup
                </h2>
                <p className="text-xs text-[#556070] mt-1">
                  Enter your assigned Registration ID (e.g. <code>TNS-001</code>), registered email, or mobile number.
                </p>
              </div>

              <form onSubmit={handleLookupSubmit} className="flex gap-2">
                <input
                  type="text"
                  required
                  value={lookupQuery}
                  onChange={(e) => setLookupQuery(e.target.value)}
                  placeholder="Enter Registration ID, Email, or Mobile..."
                  className="flex-1 p-3 rounded-lg border border-[#E5DCCB] text-xs focus:outline-none focus:ring-2 focus:ring-[#003399]/20 focus:border-[#003399] bg-[#FAF5ED] text-[#182230] transition-all"
                />
                <button
                  type="submit"
                  disabled={isSearching}
                  className="px-5 py-3 rounded-lg bg-[#003399] text-white font-bold text-xs hover:bg-[#002266] transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <Search className="w-3.5 h-3.5" />
                  <span>{isSearching ? 'Checking...' : 'Check Status'}</span>
                </button>
              </form>

              {lookupError && (
                <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-red-800 text-xs">
                  {lookupError}
                </div>
              )}

              {lookupResult && (
                <div className="p-5 rounded-xl bg-[#FAF5ED] border border-[#E5DCCB] space-y-3">
                  <div className="flex items-center justify-between border-b border-[#E5DCCB] pb-3">
                    <div>
                      <span className="text-[10px] text-[#556070] uppercase tracking-wider block">Registration ID</span>
                      <strong className="text-base font-manrope text-[#003399]">{lookupResult.registrationId}</strong>
                    </div>
                    <span className={`px-2.5 py-1 rounded text-xs font-bold uppercase ${
                      lookupResult.registrationStatus === 'Verified'
                        ? 'bg-emerald-100 text-emerald-800'
                        : lookupResult.registrationStatus === 'Rejected'
                        ? 'bg-red-100 text-red-800'
                        : 'bg-amber-100 text-amber-800'
                    }`}>
                      {lookupResult.registrationStatus}
                    </span>
                  </div>

                  <div className="text-xs space-y-1.5 text-[#182230]">
                    <p><strong>Name:</strong> {lookupResult.name}</p>
                    <p><strong>Category:</strong> {lookupResult.category}</p>
                    <p><strong>Hospital / College:</strong> {lookupResult.hospital}</p>
                    <p>
                      <strong>Payment Status:</strong>{' '}
                      <span className="font-bold text-[#003399]">{lookupResult.paymentStatus}</span>
                    </p>
                    <p>
                      <strong>Payment Reference:</strong>{' '}
                      {lookupResult.razorpayPaymentId || lookupResult.transactionId || 'Pending'}
                    </p>
                    {lookupResult.razorpayOrderId && (
                      <p><strong>Razorpay Order ID:</strong> {lookupResult.razorpayOrderId}</p>
                    )}
                    {lookupResult.verifiedAt && (
                      <p className="text-emerald-700 font-semibold">
                        ✓ Verified on {new Date(lookupResult.verifiedAt).toLocaleDateString()}
                      </p>
                    )}
                  </div>
                </div>
              )}

            </div>
          )}

        </div>
      </section>

    </div>
  );
};

export default RegistrationPage;
