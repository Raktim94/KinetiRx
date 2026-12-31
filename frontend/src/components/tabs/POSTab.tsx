import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { MoreRows, useRowLimit } from '../MoreRows';
import {
  Barcode as BarcodeIcon,
  CheckCircle2,
  MessageCircle,
  Minus,
  PackagePlus,
  Percent,
  Plus,
  Printer,
  RotateCcw,
  ScanLine,
  Search,
  Send,
  Sparkles,
  Trash2,
  Undo2,
  UserCheck,
  Zap,
} from 'lucide-react';
import {
  CartItem,
  CheckoutRequest,
  CheckoutResult,
  InvoiceConfig,
  InvoicePrintData,
  LabTest,
  Medicine,
  PatientRecord,
  SalesRecord,
} from '../../types';
import { initialLabTests } from '../../data/initialData';
import { loadDoctors } from '../../data/doctors';
import { getTodayISODate } from '../../utils/dateUtils';
import { useBarcodeScanner } from '../../hooks/useBarcodeScanner';
const CameraScannerModal = lazy(() => import('../modals/CameraScannerModal').then(x => ({ default: x.CameraScannerModal })));
const BarcodeModal = lazy(() => import('../modals/BarcodeModal').then(x => ({ default: x.BarcodeModal })));
import { getCurrencySymbol } from '../../utils/currency';
import { formatPatientId, stripPatientIdPrefix } from '../../utils/patientUtils';
import { ApiError, checkoutApi } from '../../lib/api';
import { formatAmount, roundMoney } from '../../utils/region';
import { samePhone, toE164, whatsappNumber } from '../../utils/phone';
import { pickBatch, sameProduct } from '../../utils/stock';
import { billTotals, expiryState, lineGross, settle } from '../../utils/checkout';
import { randomId } from '../../utils/random';
import { ReturnItemsModal } from '../modals/ReturnItemsModal';

// A request whose outcome is unknown survives a reload, so it can be resent
// unchanged instead of being rung up a second time.
const PENDING_KEY = 'kx_pending_checkout';
const loadPending = (): CheckoutRequest | null => {
  try {
    return JSON.parse(sessionStorage.getItem(PENDING_KEY) || 'null');
  } catch {
    return null;
  }
};

const toPrintData = (sale: SalesRecord): InvoicePrintData => {
  const addedTax = Math.max(0, roundMoney((sale.total ?? 0) - (sale.subtotal ?? 0) * (1 - (sale.discountPercent ?? 0) / 100) + (sale.refundAmount ?? 0)));
  return ({
  invNo: sale.invoiceNo || '',
  date: sale.date,
  patientId: sale.patientId || '',
  patientName: sale.cust || '',
  phone: sale.phone || '',
  ageGender: sale.ageGender || '',
  address: sale.address || '',
  doctor: sale.doctor || '',
  items: sale.itemsDetail || [],
  subtotal: sale.subtotal ?? 0,
  discountPercent: sale.discountPercent ?? 0,
  grandTotal: sale.total ?? 0,
  paidAmount: sale.paidAmount ?? 0,
  dueAmount: sale.dueAmount ?? 0,
  paymentMode: sale.mode,
  addedTax,
  includedTax: addedTax ? 0 : sale.taxAmount ?? 0,
});
};

export interface POSTabProps {
  medicines: Medicine[];
  setMedicines?: React.Dispatch<React.SetStateAction<Medicine[]>>;
  labTests?: LabTest[];
  cart: CartItem[];
  setCart: React.Dispatch<React.SetStateAction<CartItem[]>>;
  invoiceConfig: InvoiceConfig;
  patientsDue?: PatientRecord[];
  patients?: PatientRecord[];
  /** Called with the server's record once a sale is durably saved. */
  onSaleComplete: (result: CheckoutResult) => void;
  onPrintInvoice: (data: InvoicePrintData) => void;
  onOpenAIFinder?: (prefillQuery?: string) => void;
  onOpenAIFinderWithQuery?: (prefillQuery?: string) => void;
  onOrderSpecialMed?: (medName: string) => void;
}

export const POSTab: React.FC<POSTabProps> = ({
  medicines,
  setMedicines,
  labTests = initialLabTests,
  cart,
  setCart,
  invoiceConfig,
  patientsDue = [],
  patients = [],
  onSaleComplete,
  onPrintInvoice,
  onOpenAIFinder,
  onOpenAIFinderWithQuery,
  onOrderSpecialMed,
}) => {
  // Discount percentage state (0% to 100%)
  const currencySymbol = getCurrencySymbol(invoiceConfig.currency);
  const [discountPercent, setDiscountPercent] = useState<number>(0);

  // Patient Form States
  const [phone, setPhone] = useState('');
  const [patientId, setPatientId] = useState('');
  const [patientName, setPatientName] = useState('');
  const [age, setAge] = useState('');
  const [gender, setGender] = useState('');
  const [address, setAddress] = useState('');
  const [docSelect, setDocSelect] = useState('Self Prescribed / OTC');
  const [customDoc, setCustomDoc] = useState('');
  // Read fresh every render (cheap sync localStorage read) so doctors added
  // or removed from the OPD modal's manager show up here immediately.
  const doctorList = loadDoctors();

  // POS Filter States
  const [billingMode, setBillingMode] = useState<'med' | 'lab'>('med');
  const [searchQuery, setSearchQuery] = useState('');
  const [doctorGroupFilter, setDoctorGroupFilter] = useState('all');

  // Payment states
  const [method, setMethod] = useState<CheckoutRequest['payment']['method']>('cash');
  const [otherLabel, setOtherLabel] = useState('');
  const [received, setReceived] = useState<number | ''>('');
  const [splitAmount, setSplitAmount] = useState<number | ''>('');
  const [splitMethod, setSplitMethod] = useState<'upi' | 'card' | 'bank' | 'other'>('upi');
  const [lastSale, setLastSale] = useState<SalesRecord | null>(null);
  const [pending, setPending] = useState<CheckoutRequest | null>(loadPending);
  const [saving, setSaving] = useState(false);
  const [checkoutError, setCheckoutError] = useState('');
  const [cartNotice, setCartNotice] = useState('');
  const [showReturns, setShowReturns] = useState(false);

  const today = getTodayISODate();
  const warnDays = invoiceConfig.expiryWarningDays ?? 90;
  const locked = saving || pending !== null;

  const fillPatient = (matched: PatientRecord) => {
    setPatientName(matched.name || '');
    if (matched.addr || matched.address) setAddress(matched.addr || matched.address || '');
    if (matched.age) setAge(String(matched.age));
    if (matched.gender) setGender(matched.gender);
    if (matched.doc || matched.doctor) setDocSelect(matched.doc || matched.doctor || 'Self Prescribed / OTC');
  };

  // Auto match patient by phone: the whole number, and only if it is unambiguous.
  const handlePhoneChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setPhone(val);
    if (val.replace(/\D/g, '').length < 7) return;
    const matches = new Map(
      [...patientsDue, ...patients].filter(p => p.phone && samePhone(p.phone, val)).map(p => [p.id, p])
    );
    if (matches.size !== 1) return;
    const [matched] = matches.values();
    setPatientId(matched.id);
    fillPatient(matched);
  };

  // Auto match patient by Patient ID
  const handlePatientIdChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setPatientId(val);

    if (val.trim().length >= 1) {
      const target = stripPatientIdPrefix(val).toLowerCase();
      const matched =
        patientsDue.find(p => stripPatientIdPrefix(p.id).toLowerCase() === target) ||
        patients.find(p => stripPatientIdPrefix(p.id).toLowerCase() === target);

      if (matched) {
        if (matched.phone) setPhone(matched.phone);
        fillPatient(matched);
      }
    }
  };

  const resetBillingFields = () => {
    setCart([]);
    setPatientId('');
    setPhone('');
    setPatientName('');
    setAge('');
    setGender('');
    setAddress('');
    setDocSelect('Self Prescribed / OTC');
    setCustomDoc('');
    setMethod('cash');
    setOtherLabel('');
    setReceived('');
    setSplitAmount('');
    setDiscountPercent(0);
    setCartNotice('');
  };

  const handleStartNewBill = () => {
    if (locked) return;
    resetBillingFields();
    setLastSale(null);
    setCheckoutError('');
  };

  const handleAddToCart = (item: Medicine | LabTest, unitType: 'strip' | 'loose', qty = 1) => {
    if (locked) return;
    const med = item as Medicine;
    if (med.recalled) {
      setCartNotice(`${item.name} is recalled and cannot be sold.`);
      return;
    }
    if (!med.isLabTest && ['expired', 'invalid'].includes(expiryState(med.expiry, today, warnDays))) {
      setCartNotice(`${item.name} (batch ${med.batch}) cannot be sold: expiry ${med.expiry} has passed or cannot be read.`);
      return;
    }
    setCartNotice('');
    const tabs = Math.max(1, Math.round(Number(item.tabsPerStrip) || 1));
    const mrp = Number(item.mrp) || 0;
    const price = unitType === 'loose' ? mrp / tabs : mrp;

    setCart(prev => {
      const existing = prev.find(c => c.itemId === item.id && c.unitType === unitType);
      if (existing) return prev.map(c => (c === existing ? { ...c, qty: c.qty + qty } : c));
      return [
        ...prev,
        {
          cartId: randomId(),
          itemId: item.id,
          medicineId: item.id,
          name: unitType === 'loose' ? `${item.name} (loose)` : item.name,
          batch: med.batch,
          expiry: med.expiry,
          qty,
          unitType,
          price,
          mrp,
          tabsPerStrip: tabs,
          rack: item.rack,
          gst: Number(med.gst) || 0,
        },
      ];
    });
  };

  // Barcode scan (hardware USB scanner + camera) → find matching medicine/lab test and add to cart
  const [showCameraScanner, setShowCameraScanner] = useState(false);
  const [scanFeedback, setScanFeedback] = useState<{ ok: boolean; msg: string } | null>(null);
  // Generate/print a barcode for a stock item right from the billing counter
  // (previously only reachable via the Inventory tab) — reuses the same
  // BarcodeModal + EAN-13 generator as InventoryTab. Only items actually
  // backed by `medicines` (real stock rows) can get one; the separate
  // hardcoded `labTests` demo list has no persisted record to attach it to.
  // Stores just the id and re-derives the live item from `medicines` on
  // every render, so a freshly-generated barcode shows immediately instead
  // of leaving the modal stuck on "No barcode assigned yet."
  const [barcodeTargetId, setBarcodeTargetId] = useState<string | null>(null);
  const barcodeTarget = medicines.find(m => m.id === barcodeTargetId) || null;

  const handleBarcodeScan = (code: string) => {
    const trimmed = code.trim();
    if (!trimmed) return;
    const match: Medicine | LabTest | undefined =
      pickBatch(medicines.filter(m => m.barcode === trimmed), today) || labTests.find(t => t.barcode === trimmed);
    if (match) {
      handleAddToCart(match, 'strip', 1);
      // A keyboard-wedge scanner also types into the focused search box.
      setSearchQuery('');
      setScanFeedback({ ok: true, msg: `Added: ${match.name}` });
    } else {
      setSearchQuery(trimmed);
      setScanFeedback({ ok: false, msg: `No item found for barcode ${trimmed} — showing search instead` });
    }
    setShowCameraScanner(false);
    window.setTimeout(() => setScanFeedback(null), 3500);
  };

  // Hardware USB scanner acts as a fast keyboard — listen while POS is mounted
  useBarcodeScanner({ onScan: handleBarcodeScan, enabled: true });

  // Quantity modification handlers
  const handleUpdateQty = (cartId: string, newQty: number) => {
    if (locked) return;
    if (newQty <= 0) {
      handleRemoveItem(cartId);
      return;
    }
    setCart(prev =>
      prev.map(c => {
        if (c.cartId !== cartId) return c;
        if (c.unitType !== 'return') return { ...c, qty: newQty };
        const qty = Math.min(newQty, c.maxQty ?? newQty);
        return { ...c, qty, refund: (c.price || 0) * qty };
      })
    );
  };

  const handleRemoveItem = (cartId: string) => {
    if (locked) return;
    setCart(prev => prev.filter(c => c.cartId !== cartId));
  };

  // Prompt for loose units
  const handlePromptLoose = (med: Medicine) => {
    const tabs = med.tabsPerStrip || 10;
    const input = window.prompt(`How many loose units for ${med.name}? (Units per pack: ${tabs})`, '2');
    if (!input) return;
    const count = parseInt(input, 10);
    if (!isNaN(count) && count > 0) {
      handleAddToCart(med, 'loose', count);
    }
  };

  const safeDiscountPercent = Math.min(100, Math.max(0, Number(discountPercent) || 0));
  const totals = billTotals(cart, safeDiscountPercent, invoiceConfig.pricesIncludeTax ?? true);
  const split = splitAmount === '' ? 0 : Math.max(0, splitAmount);
  const tender = settle(totals.total, method, received, method === 'due' ? 0 : split);
  const refundOwed = totals.total < 0;

  const send = async (request: CheckoutRequest) => {
    setSaving(true);
    setCheckoutError('');
    sessionStorage.setItem(PENDING_KEY, JSON.stringify(request));
    try {
      const result = await checkoutApi.submit(request);
      sessionStorage.removeItem(PENDING_KEY);
      setPending(null);
      setLastSale(result.sale);
      resetBillingFields();
      onSaleComplete(result);
      onPrintInvoice(toPrintData(result.sale));
    } catch (err) {
      // Status 0 or 5xx: the server may or may not have saved it.
      const unknown = !(err instanceof ApiError) || err.status === 0 || err.status >= 500;
      if (unknown) {
        setPending(request);
        setCheckoutError('Not confirmed by the server. Retry: it cannot charge or deduct twice.');
      } else {
        sessionStorage.removeItem(PENDING_KEY);
        setPending(null);
        setCheckoutError(err.describe());
      }
    } finally {
      setSaving(false);
    }
  };

  const handleGenerateBill = () => {
    if (saving) return;
    if (pending) return void send(pending);
    if (cart.length === 0) return setCheckoutError('Add at least one item to the bill.');
    if (tender.error) return setCheckoutError(tender.error);
    if (tender.due > 0 && !patientName.trim() && !patientId.trim()) {
      return setCheckoutError('Enter the customer name to put money on credit.');
    }
    void send({
      idempotencyKey: randomId(),
      date: today,
      customer: {
        patientId: stripPatientIdPrefix(patientId),
        name: patientName.trim(),
        phone: phone.trim(),
        phoneE164: toE164(phone),
        age: age.trim(),
        gender,
        address: address.trim(),
        doctor: docSelect === 'CUSTOM' ? customDoc.trim() : docSelect,
      },
      lines: cart
        .filter(c => c.unitType !== 'return')
        .map(c => ({ medicineId: c.medicineId || c.itemId || '', unit: c.unitType === 'loose' ? 'loose' : 'pack', qty: c.qty })),
      returns: cart
        .filter(c => c.unitType === 'return')
        .map(c => ({ saleId: c.saleId!, lineNo: c.lineNo!, qty: c.qty, restock: !!c.restock })),
      discountPercent: safeDiscountPercent,
      payment: {
        method,
        label: method === 'other' ? otherLabel.trim() : '',
        tendered: method === 'due' || received === '' ? undefined : received,
        split: method !== 'due' && split > 0 ? { method: splitMethod, amount: split } : undefined,
      },
      expectedTotal: totals.total,
    });
  };

  // The receipt is shared only for a saved invoice, never for an open cart.
  const handleSendWhatsAppBill = () => {
    if (!lastSale) return;
    const to = whatsappNumber(lastSale.phone || '');
    if (!to) {
      setCheckoutError('That invoice has no valid mobile number (include the country code).');
      return;
    }
    const money = (v: number) => `${currencySymbol}${formatAmount(v)}`;
    const items = (lastSale.itemsDetail || []).map(i => `• ${i.name} × ${i.qty} = ${money(i.total)}`).join('\n');
    const due = lastSale.dueAmount ? `\nDue: ${money(lastSale.dueAmount)}` : '';
    const msg = `*${invoiceConfig.name}*\n${invoiceConfig.addr}\nPh: ${invoiceConfig.phone}\nInvoice ${lastSale.invoiceNo} · ${lastSale.date} · ${formatPatientId(lastSale.patientId || '')}\n\n${items}\n\nTotal: ${money(lastSale.total ?? 0)}\nPaid (${lastSale.mode}): ${money(lastSale.paidAmount ?? 0)}${due}\n\n${invoiceConfig.terms}`;
    window.open(`https://wa.me/${to}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener');
  };

  const handleSendWhatsAppInvite = () => {
    const to = whatsappNumber(phone);
    if (!to) {
      setCartNotice('Enter a valid mobile number (include the country code) to send the channel link.');
      return;
    }
    const msg = `Hello ${patientName || 'Customer'},\nJoin our WhatsApp channel for updates from ${invoiceConfig.name}:\n${invoiceConfig.waGroup}`;
    window.open(`https://wa.me/${to}?text=${encodeURIComponent(msg)}`, '_blank', 'noopener');
  };

  const triggerAIFinder = (q?: string) => {
    if (onOpenAIFinderWithQuery) {
      onOpenAIFinderWithQuery(q || searchQuery);
    } else if (onOpenAIFinder) {
      onOpenAIFinder(q || searchQuery);
    }
  };

  // F2 jumps to the medicine search, F9 saves the bill.
  const searchRef = useRef<HTMLInputElement>(null);
  const saveRef = useRef(handleGenerateBill);
  useEffect(() => {
    saveRef.current = handleGenerateBill;
  });
  useEffect(() => {
    searchRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      // Not while a dialog is open over the bill.
      if (document.querySelector('dialog[open], [aria-modal="true"], .fixed.inset-0')) return;
      if (e.key === 'F2') {
        e.preventDefault();
        searchRef.current?.select();
        searchRef.current?.focus();
      } else if (e.key === 'F9' && !e.repeat) {
        e.preventDefault();
        saveRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Enter in the search box adds the best batch of the first match.
  const handleSearchEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || e.defaultPrevented || !searchQuery.trim()) return;
    e.preventDefault();
    const first = filteredItems[0];
    if (!first) return;
    const batches = (filteredItems as Medicine[]).filter(m => sameProduct(m, first));
    handleAddToCart(pickBatch(batches, today) ?? first, 'strip', 1);
    setSearchQuery('');
  };

  // Filter items list
  const labStockItems = medicines.filter(m => m.isLabTest || m.itemType === 'lab_test');
  const currentList = billingMode === 'med' ? medicines : [...labTests, ...labStockItems];
  // Real doctor-specific groups actually present in stock — never a
  // hardcoded demo name. "General" is the default/unassigned bucket, not a
  // doctor group, so it's excluded from this filter's own options.
  const availableDoctorGroups = Array.from(
    new Set(medicines.map(m => m.group).filter((g): g is string => !!g && g !== 'General'))
  ).sort();
  const filteredItems = currentList.filter(item => {
    const q = searchQuery.toLowerCase();
    const matchQuery =
      item.name.toLowerCase().includes(q) ||
      (item.salt && item.salt.toLowerCase().includes(q)) ||
      (item.company && item.company.toLowerCase().includes(q));
    const matchDoctorGroup =
      doctorGroupFilter === 'all' ||
      ('group' in item && item.group === doctorGroupFilter);
    return matchQuery && matchDoctorGroup;
  })
    // Same product: the batch that expires first is listed first.
    .sort((a, b) => a.name.localeCompare(b.name)
      || (('expiry' in a && (a as Medicine).expiry) || '9999').localeCompare(('expiry' in b && (b as Medicine).expiry) || '9999'));

  const filteredItemsPage = useRowLimit(filteredItems);
  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
      {showReturns && (
        <ReturnItemsModal
          currencySymbol={currencySymbol}
          onClose={() => setShowReturns(false)}
          onAdd={items => setCart(prev => [...prev.filter(c => !items.some(i => i.saleId === c.saleId && i.lineNo === c.lineNo)), ...items])}
        />
      )}
      {/* LEFT 2 COLS: PATIENT INFO & PRODUCT SELECTOR */}
      <div className="lg:col-span-2 space-y-5">
        {/* PATIENT & DOCTOR INFO CARD */}
        <div className="p-5 rounded-3xl bg-surface/90 backdrop-blur-2xl border border-border shadow-2xl space-y-4 text-xs text-text">
          <div className="flex justify-between items-center flex-wrap gap-2">
            <h4 className="font-bold text-text uppercase flex items-center gap-2 text-sm tracking-wide">
              <div className="w-7 h-7 rounded-lg bg-primary/10 border border-primary/30 flex items-center justify-center text-primary">
                <UserCheck className="w-4 h-4" />
              </div>
              <span>Patient & Doctor Information</span>
            </h4>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowReturns(true)}
                disabled={locked}
                className="btn btn-secondary text-xs"
              >
                <Undo2 className="w-3.5 h-3.5" aria-hidden /> Return items
              </button>
              <button
                id="btn-new-bill-reset"
                type="button"
                onClick={handleStartNewBill}
                className="text-primary bg-primary/10 border border-primary/30 px-3 py-1.5 rounded-xl text-xs font-semibold hover:bg-primary/15 flex items-center gap-1.5 transition backdrop-blur-md cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5 text-primary" /> + New Bill
              </button>
              <button
                id="btn-pos-wa-invite"
                type="button"
                onClick={handleSendWhatsAppInvite}
                className="text-emerald-800 dark:text-emerald-300 bg-emerald-500/20 border border-emerald-500/30 px-3 py-1.5 rounded-xl text-xs font-semibold hover:bg-emerald-500/30 flex items-center gap-1.5 transition backdrop-blur-md cursor-pointer"
              >
                <MessageCircle className="w-3.5 h-3.5 text-emerald-800 dark:text-emerald-400" /> WhatsApp Channel
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
            <div className="lg:col-span-2">
              <label htmlFor="pos-phone" className="font-medium text-text-muted block mb-1 text-xs">
                Mobile number
              </label>
              <input
                type="text"
                id="pos-phone"
                aria-label="Mobile number"
                value={phone}
                onChange={handlePhoneChange}
                placeholder="Mobile, with country code if abroad"
                className="w-full p-2.5 bg-surface border border-border rounded-xl font-mono font-bold text-text placeholder:text-text-muted focus:bg-bg focus:border-primary focus:outline-hidden backdrop-blur-md"
              />
            </div>

            <div>
              <label className="font-medium text-text-muted block mb-1 text-xs">
                Patient ID
              </label>
              <div className="flex items-stretch rounded-xl border border-border bg-surface focus-within:border-primary focus-within:bg-bg overflow-hidden">
                <span className="flex items-center pl-2.5 pr-1 font-mono font-bold text-text-muted select-none">
                  P-
                </span>
                <input
                  type="text"
                  id="pos-pid"
                aria-label="Patient ID"
                  value={stripPatientIdPrefix(patientId)}
                  onChange={handlePatientIdChange}
                  placeholder="Auto"
                  className="w-full p-2.5 pl-0 bg-transparent font-mono font-bold text-primary placeholder:text-text-muted outline-none"
                  title="Type registered Patient ID to auto-populate details"
                />
              </div>
            </div>

            <div className="lg:col-span-2">
              <label htmlFor="pos-pname" className="font-medium text-text-muted block mb-1 text-xs">
                Patient name
              </label>
              <input
                type="text"
                id="pos-pname"
                aria-label="Patient name"
                value={patientName}
                onChange={e => setPatientName(e.target.value)}
                placeholder="Enter patient name..."
                className="w-full p-2.5 bg-surface border border-border rounded-xl text-text placeholder:text-text-muted focus:bg-bg focus:border-primary focus:outline-hidden backdrop-blur-md"
              />
            </div>

            <div>
              <label htmlFor="pos-age" className="font-medium text-text-muted block mb-1 text-xs">Age</label>
              <input
                type="number"
                id="pos-age"
                aria-label="Age"
                value={age}
                onChange={e => setAge(e.target.value)}
                placeholder="e.g. 45"
                className="w-full p-2.5 bg-surface border border-border rounded-xl text-text placeholder:text-text-muted focus:bg-bg focus:border-primary focus:outline-hidden backdrop-blur-md"
              />
            </div>

            <div>
              <label htmlFor="pos-gender" className="font-medium text-text-muted block mb-1 text-xs">Gender</label>
              <select
                id="pos-gender"
                aria-label="Gender"
                value={gender}
                onChange={e => setGender(e.target.value)}
                className="w-full p-2.5 bg-surface border border-border rounded-xl text-text outline-none focus:border-primary backdrop-blur-md"
              >
                <option value="">Not recorded</option>
                <option value="Male">Male</option>
                <option value="Female">Female</option>
                <option value="Other">Other</option>
              </select>
            </div>

            <div className="lg:col-span-2">
              <label htmlFor="pos-paddr" className="font-medium text-text-muted block mb-1 text-xs">
                Address
              </label>
              <input
                type="text"
                id="pos-paddr"
                aria-label="Address"
                value={address}
                onChange={e => setAddress(e.target.value)}
                placeholder="Town or area"
                className="w-full p-2.5 bg-surface border border-border rounded-xl text-text placeholder:text-text-muted focus:bg-bg focus:border-primary focus:outline-hidden backdrop-blur-md"
              />
            </div>

            <div className="lg:col-span-3">
              <label htmlFor="pos-doc" className="font-medium text-text-muted block mb-1 text-xs">
                Doctor Reference
              </label>
              <div className="flex gap-2">
                <select
                  id="pos-doc"
                aria-label="Doctor reference"
                  value={docSelect}
                  onChange={e => setDocSelect(e.target.value)}
                  className="w-full p-2.5 bg-surface border border-border rounded-xl text-text outline-none focus:border-primary backdrop-blur-md"
                >
                  <option value="Self Prescribed / OTC">Self Prescribed / OTC</option>
                  {doctorList.map((d, idx) => (
                    <option key={idx} value={d}>
                      {d}
                    </option>
                  ))}
                  <option value="CUSTOM">-- Type Custom Doctor Name --</option>
                </select>
                {docSelect === 'CUSTOM' && (
                  <input
                    type="text"
                    id="pos-custom-doc"
                    value={customDoc}
                    onChange={e => setCustomDoc(e.target.value)}
                    placeholder="Doctor name..."
                    className="w-full p-2.5 bg-surface border border-primary/50 rounded-xl text-text placeholder:text-text-muted focus:bg-bg focus:border-primary focus:outline-hidden backdrop-blur-md"
                  />
                )}
              </div>
            </div>
          </div>
        </div>

        {/* ITEMS & BILLING SELECTOR CARD */}
        <div className="p-5 rounded-3xl bg-surface/90 backdrop-blur-2xl border border-border shadow-2xl space-y-4">
          <div className="flex flex-wrap justify-between items-center gap-3 border-b border-border pb-3">
            {/* Mode toggle */}
            <div className="flex gap-1 p-1 bg-surface border border-border rounded-2xl backdrop-blur-md">
              <button
                id="bill-type-med"
                type="button"
                onClick={() => setBillingMode('med')}
                className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                  billingMode === 'med'
                    ? 'bg-primary text-primary-foreground shadow-md shadow-primary/30'
                    : 'text-text-muted hover:text-text'
                }`}
              >
                Medicines
              </button>
              <button
                id="bill-type-lab"
                type="button"
                onClick={() => setBillingMode('lab')}
                className={`px-3.5 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                  billingMode === 'lab'
                    ? 'bg-primary text-primary-foreground shadow-md shadow-primary/30'
                    : 'text-text-muted hover:text-text'
                }`}
              >
                Lab Tests
              </button>
            </div>

            {/* Filter & AI Search bar */}
            <div className="flex items-center gap-2 flex-wrap">
              {billingMode === 'med' && availableDoctorGroups.length > 0 && (
                <select
                  id="pos-filter-group"
                  value={doctorGroupFilter}
                  onChange={e => setDoctorGroupFilter(e.target.value)}
                  className="p-2 bg-surface border border-border rounded-xl text-xs text-text outline-none focus:border-primary"
                >
                  <option value="all">All Medicines</option>
                  {availableDoctorGroups.map(g => (
                    <option key={g} value={g}>
                      {g} Group
                    </option>
                  ))}
                </select>
              )}

              <div className="relative">
                <Search className="w-3.5 h-3.5 text-text-muted absolute left-3 top-3" />
                <input
                  type="text"
                  id="pos-search-input"
                  ref={searchRef}
                  onKeyDown={handleSearchEnter}
                  aria-keyshortcuts="F2"
                  title="F2 to search, Enter to add"
                aria-label="Search by brand or salt"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  placeholder="Search brand, salt..."
                  className="pl-9 pr-3 py-2 bg-surface border border-border rounded-xl text-xs w-48 sm:w-56 text-text placeholder:text-text-muted focus:bg-bg focus:border-primary focus:outline-hidden backdrop-blur-md"
                />
              </div>

              <button
                id="btn-open-ai-finder"
                type="button"
                onClick={() => triggerAIFinder(searchQuery)}
                className="bg-primary/10 hover:bg-primary/15 text-primary border border-primary/40 px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-md transition backdrop-blur-md cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5 text-primary" />
                <span>AI Salt Finder</span>
              </button>

              <button
                id="btn-open-camera-scanner"
                type="button"
                onClick={() => setShowCameraScanner(true)}
                title="Scan a barcode or QR code with your camera. A USB/handheld barcode scanner works automatically without clicking anything."
                className="bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-800 dark:text-emerald-300 border border-emerald-500/40 px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-md transition backdrop-blur-md cursor-pointer"
              >
                <ScanLine className="w-3.5 h-3.5" />
                <span>Scan Barcode</span>
              </button>

              {scanFeedback && (
                <span
                  className={`text-[11px] font-semibold px-2.5 py-1 rounded-lg border flex items-center gap-1.5 animate-in fade-in ${
                    scanFeedback.ok
                      ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-800 dark:text-emerald-300'
                      : 'bg-amber-500/15 border-amber-500/30 text-amber-800 dark:text-amber-300'
                  }`}
                >
                  <BarcodeIcon className="w-3 h-3" />
                  <span>{scanFeedback.msg}</span>
                </span>
              )}
            </div>
          </div>

          {showCameraScanner && (
            <Suspense fallback={null}>
              <CameraScannerModal onClose={() => setShowCameraScanner(false)} onScan={handleBarcodeScan} />
            </Suspense>
          )}

          {barcodeTarget && (
            <Suspense fallback={null}>
              <BarcodeModal
                isOpen
                onClose={() => setBarcodeTargetId(null)}
                medicine={barcodeTarget}
                medicines={medicines}
                setMedicines={setMedicines}
              />
            </Suspense>
          )}

          {/* Items Table */}
          <div tabIndex={0} className="overflow-y-auto max-h-80 border border-border rounded-2xl bg-surface backdrop-blur-md">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="bg-bg text-[11px] font-semibold text-text-muted uppercase sticky top-0 backdrop-blur-md">
                <tr>
                  <th className="p-3">Item Name & Brand</th>
                  <th className="p-3">Salt Composition</th>
                  <th className="p-3">Stock & Rack</th>
                  <th className="p-3 font-mono">MRP ({currencySymbol})</th>
                  <th className="p-3 text-center">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filteredItems.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="p-8 text-center text-text-muted">
                      No medicines or tests found matching "{searchQuery}". Click{' '}
                      <button
                        type="button"
                        onClick={() => triggerAIFinder(searchQuery)}
                        className="text-primary underline font-bold"
                      >
                        AI Salt Finder
                      </button>{' '}
                      to look up generic equivalents.
                    </td>
                  </tr>
                ) : (
                  filteredItemsPage.shown.map(item => {
                    const isMed = 'tabsPerStrip' in item && item.tabsPerStrip > 1;
                    const isLowStock = item.stock <= 5;
                    const med = item as Medicine;
                    const expiry = !('expiry' in item) || med.isLabTest ? 'ok' : expiryState(med.expiry, today, warnDays);
                    const blocked = expiry === 'expired' || expiry === 'invalid' || !!med.recalled;

                    return (
                      <tr key={item.id} className="hover:bg-surface transition text-text">
                        <td className="p-3">
                          <span className="font-bold text-text block">{item.name}</span>
                          <span className="text-[10px] text-text-muted">
                            {item.company} | {'pack' in item ? (item as Medicine).pack : 'Diagnostic Lab'}
                          </span>
                        </td>
                        <td className="p-3">
                          <span className="font-medium text-text-muted block">{item.salt}</span>
                          {'group' in item && (
                            <span className="text-[10px] text-primary font-semibold">
                              {(item as Medicine).group}
                            </span>
                          )}
                        </td>
                        <td className="p-3">
                          <span
                            className={`font-bold ${
                              isLowStock ? 'text-rose-700 dark:text-rose-400' : 'text-text'
                            }`}
                          >
                            {Number(formatAmount(item.stock))} {isMed ? 'packs' : 'units'}
                          </span>
                          <span
                            className={`block text-[10px] font-semibold ${
                              item.stock > 0
                                ? 'text-emerald-800 dark:text-emerald-400'
                                : 'text-rose-700 dark:text-rose-400'
                            }`}
                          >
                            {item.stock > 0 ? 'In Stock' : 'Out of Stock'}
                          </span>
                          <span className="block text-[10px] text-text-muted">
                            Rack: <b className="text-text">{item.rack}</b>
                            {expiry !== 'ok' && (
                              <span className={`font-bold ml-1.5 ${expiry === 'expired' || expiry === 'invalid' ? 'text-danger' : 'text-amber-800 dark:text-amber-300'}`}>
                                • {expiry === 'invalid' ? `Unreadable expiry ${med.expiry}` : expiry === 'expired' ? `Expired ${med.expiry}` : expiry === 'near' ? `Expires ${med.expiry}` : 'No expiry recorded'}
                              </span>
                            )}
                            {med.recalled && <span className="font-bold ml-1.5 text-danger">• Recalled</span>}
                          </span>
                        </td>
                        <td className="p-3 font-bold font-mono text-text">
                          {currencySymbol} {formatAmount(item.mrp)}
                        </td>
                        <td className="p-3 text-center">
                          <div className="flex items-center justify-center gap-1.5 flex-wrap">
                            <button
                              type="button"
                              disabled={blocked || locked}
                              onClick={() => handleAddToCart(item, 'strip', 1)}
                              className="bg-primary/10 hover:bg-primary/15 text-primary border border-primary/40 px-2.5 py-1 rounded-lg text-[11px] font-bold transition flex items-center gap-0.5 cursor-pointer backdrop-blur-sm disabled:opacity-40 disabled:cursor-not-allowed"
                            >
                              <Plus className="w-3 h-3" /> Strip
                            </button>
                            {isMed && (
                              <button
                                type="button"
                                disabled={blocked || locked}
                                onClick={() => handlePromptLoose(item as Medicine)}
                                className="bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-800 dark:text-emerald-300 border border-emerald-500/40 px-2 py-1 rounded-lg text-[11px] font-bold transition cursor-pointer backdrop-blur-sm"
                              >
                                + Loose
                              </button>
                            )}
                            {medicines.some(m => m.id === item.id) && (
                              <button
                                type="button"
                                onClick={() => setBarcodeTargetId(item.id)}
                                aria-label={`Barcode for ${item.name}`}
                                title={item.barcode ? 'View / print barcode' : 'Generate a barcode for this item'}
                                className="bg-primary/10 hover:bg-primary/15 text-primary border border-primary/30 p-1 rounded-lg transition cursor-pointer backdrop-blur-sm"
                              >
                                <BarcodeIcon className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
            <MoreRows hidden={filteredItemsPage.hidden} onMore={filteredItemsPage.showMore} />
          </div>
        </div>
      </div>

      {/* RIGHT COL: CART & PAYMENT PANEL */}
      <div className="p-5 rounded-3xl bg-surface/90 backdrop-blur-2xl border border-border shadow-2xl flex flex-col justify-between min-h-[580px] text-text space-y-4">
        <div className="space-y-4">
          <div className="flex justify-between items-center pb-3 border-b border-border">
            <h3 className="font-bold text-text text-base flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-emerald-500/20 border border-emerald-500/30 flex items-center justify-center text-emerald-800 dark:text-emerald-400">
                <Zap className="w-4 h-4" />
              </div>
              <span>Cart Items</span>
            </h3>
            <span
              id="cart-item-count"
              className="bg-primary/10 border border-primary/30 text-primary text-xs px-3 py-0.5 rounded-full font-bold font-mono"
            >
              {cart.length} {cart.length === 1 ? 'Item' : 'Items'}
            </span>
          </div>

          {cartNotice && (
            <p role="alert" className="p-2.5 rounded-xl border border-danger/40 bg-danger/10 text-danger text-xs font-medium">
              {cartNotice}
            </p>
          )}

          {/* Cart item list */}
          <div
            id="cart-items-wrapper"
            className="py-1 space-y-2 overflow-y-auto max-h-60 text-xs pr-1"
          >
            {cart.length === 0 ? (
              <div className="text-center py-10 text-text-muted space-y-2 border border-dashed border-border rounded-2xl bg-surface">
                <PackagePlus className="w-8 h-8 mx-auto text-text-muted" />
                <p className="font-medium text-text-muted">Your cart is empty</p>
                <p className="text-[11px] text-text-muted">Add with "+ Strip" or "+ Loose", or scan a barcode</p>
              </div>
            ) : (
              cart.map((c) => {
                const itemPrice = Number(c.price ?? c.mrp ?? 0);
                const itemQty = c.qty;
                const rowTotal = lineGross(c);
                const isReturn = c.unitType === 'return';

                return (
                  <div
                    key={c.cartId}
                    className="p-3 rounded-2xl bg-surface border border-border backdrop-blur-md space-y-2"
                  >
                    <div className="flex justify-between items-start">
                      <div className="space-y-0.5">
                        <p className={`font-semibold text-xs ${isReturn ? 'text-rose-700 dark:text-rose-400' : 'text-text'}`}>
                          {c.name}
                        </p>
                        <div className="flex items-center gap-2 text-[10px] text-text-muted font-mono">
                          <span>Unit: {currencySymbol} {formatAmount(itemPrice)}</span>
                          {c.batch && <span>• B: {c.batch}</span>}
                          {c.rack && <span>• {c.rack}</span>}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRemoveItem(c.cartId)}
                        className="text-rose-700 dark:text-rose-400 hover:text-rose-700 dark:hover:text-rose-300 p-1 rounded-lg hover:bg-rose-500/20 transition cursor-pointer"
                        title="Remove Item"
                        aria-label={`Remove ${c.name}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {/* Quantity Selector & Row Total */}
                    <div className="flex justify-between items-center pt-1 border-t border-border">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleUpdateQty(c.cartId, itemQty - 1)}
                          className="w-6 h-6 rounded-lg bg-bg hover:bg-border text-text flex items-center justify-center font-bold text-xs transition cursor-pointer"
                          title="Decrease quantity"
                          aria-label={`Decrease ${c.name}`}
                        >
                          <Minus className="w-3 h-3" />
                        </button>
                        <input
                          type="number"
                          min="1"
                          aria-label={`Quantity of ${c.name}`}
                          value={itemQty}
                          onChange={e => {
                            const val = parseInt(e.target.value, 10);
                            handleUpdateQty(c.cartId, isNaN(val) ? 1 : val);
                          }}
                          className="w-12 text-center p-1 bg-surface border border-border rounded-lg text-text font-mono font-bold text-xs outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => handleUpdateQty(c.cartId, itemQty + 1)}
                          className="w-6 h-6 rounded-lg bg-bg hover:bg-border text-text flex items-center justify-center font-bold text-xs transition cursor-pointer"
                          title="Increase quantity"
                          aria-label={`Increase ${c.name}`}
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                        <span className="text-[10px] text-text-muted uppercase font-mono ml-1">
                          {c.unitType === 'loose' ? 'units' : c.unitType === 'return' ? (c.restock ? 'return to stock' : 'return, not restocked') : 'packs'}
                        </span>
                      </div>

                      <div className="text-right">
                        <span
                          className={`font-bold font-mono text-xs ${
                            isReturn ? 'text-rose-700 dark:text-rose-400' : 'text-emerald-800 dark:text-emerald-400'
                          }`}
                        >
                          {currencySymbol} {formatAmount(rowTotal)}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Totals, Discounts & Payment section */}
        <div className="border-t border-border pt-3 space-y-3 text-xs">
          {/* Subtotal */}
          <div className="flex justify-between items-center text-text-muted">
            <span className="font-medium">Sub-Total:</span>
            <span className="font-bold font-mono text-text text-sm">{currencySymbol} {formatAmount(totals.subtotal)}</span>
          </div>

          {/* Discount Selector */}
          <div className="p-2.5 rounded-2xl bg-surface border border-border space-y-2">
            <div className="flex justify-between items-center">
              <span className="text-text-muted flex items-center gap-1 font-medium">
                <Percent className="w-3.5 h-3.5 text-primary" />
                <span>Discount:</span>
              </span>
              <span className="font-mono font-bold text-amber-800 dark:text-amber-400">
                - {currencySymbol} {formatAmount(totals.discount)}
              </span>
            </div>

            {/* Quick discount buttons & manual input */}
            <div className="flex items-center gap-1.5 flex-wrap">
              {[0, 5, 10, 15, 20].map(pct => (
                <button
                  key={pct}
                  type="button"
                  onClick={() => setDiscountPercent(pct)}
                  className={`px-2 py-1 rounded-lg font-mono text-[11px] font-bold transition cursor-pointer ${
                    safeDiscountPercent === pct
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-surface hover:bg-bg text-text-muted border border-border'
                  }`}
                >
                  {pct}%
                </button>
              ))}
              <div className="flex items-center gap-1 ml-auto">
                <input
                  type="number"
                  min="0"
                  max="100"
                  aria-label="Discount percent"
                  value={discountPercent}
                  onChange={e => setDiscountPercent(parseFloat(e.target.value) || 0)}
                  placeholder="Custom %"
                  className="w-16 p-1 bg-surface border border-primary/50 rounded-lg text-xs font-bold font-mono text-center text-text outline-none"
                />
                <span className="text-text-muted font-bold">%</span>
              </div>
            </div>
          </div>

          {totals.refund > 0 && (
            <div className="flex justify-between items-center text-text-muted">
              <span className="font-medium">Returns:</span>
              <span className="font-bold font-mono text-danger">- {currencySymbol} {formatAmount(totals.refund)}</span>
            </div>
          )}

          <div className="flex justify-between items-center bg-primary/12 p-3.5 rounded-2xl border border-primary/30">
            <span className="font-extrabold text-text text-sm">{refundOwed ? 'Refund to customer' : 'Total'}</span>
            <span id="pos-grandtotal" className="font-black text-text text-xl font-mono tabular-nums">
              {currencySymbol} {formatAmount(Math.abs(totals.total))}
            </span>
          </div>

          <fieldset disabled={locked} className="space-y-2">
            <label className="block text-xs font-medium text-text-muted">
              {refundOwed ? 'Refund by' : 'Payment method'}
              <select
                id="pos-pay-mode"
                value={method}
                onChange={e => setMethod(e.target.value as typeof method)}
                className="mt-1 w-full min-h-11 px-2.5 bg-surface border border-border rounded-xl text-sm text-text"
              >
                <option value="cash">Cash</option>
                <option value="upi">UPI / mobile wallet</option>
                <option value="card">Debit or credit card</option>
                <option value="bank">Bank transfer</option>
                <option value="other">Other</option>
                {!refundOwed && <option value="due">On credit (pay later)</option>}
              </select>
            </label>
            {method === 'other' && (
              <label className="block text-xs font-medium text-text-muted">
                Name of payment method
                <input
                  id="pos-custom-pay-mode"
                  value={otherLabel}
                  onChange={e => setOtherLabel(e.target.value)}
                  maxLength={60}
                  className="mt-1 w-full min-h-11 px-2.5 bg-surface border border-border rounded-xl text-sm text-text"
                />
              </label>
            )}

            {!refundOwed && method !== 'due' && (
              <>
                <label className="block text-xs font-medium text-text-muted">
                  Amount received (blank means exact)
                  <input
                    type="number"
                    inputMode="decimal"
                    min={0}
                    step="any"
                    id="pos-paid-amt"
                    value={received}
                    onChange={e => setReceived(e.target.value === '' ? '' : Number(e.target.value))}
                    placeholder={formatAmount(Math.max(0, totals.total - split))}
                    className="mt-1 w-full min-h-11 px-2.5 bg-surface border border-border rounded-xl text-sm font-bold font-mono text-text"
                  />
                </label>
                <details className="text-xs">
                  <summary className="min-h-8 cursor-pointer font-medium text-primary">Split with a second method</summary>
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <select
                      aria-label="Second payment method"
                      value={splitMethod}
                      onChange={e => setSplitMethod(e.target.value as typeof splitMethod)}
                      className="min-h-11 px-2 bg-surface border border-border rounded-xl text-text"
                    >
                      <option value="upi">UPI / wallet</option>
                      <option value="card">Card</option>
                      <option value="bank">Bank transfer</option>
                      <option value="other">Other</option>
                    </select>
                    <input
                      type="number"
                      inputMode="decimal"
                      min={0}
                      step="any"
                      aria-label="Amount paid by the second method"
                      value={splitAmount}
                      onChange={e => setSplitAmount(e.target.value === '' ? '' : Number(e.target.value))}
                      className="min-h-11 px-2.5 bg-surface border border-border rounded-xl font-mono text-text"
                    />
                  </div>
                </details>
              </>
            )}

            {!refundOwed && (tender.change > 0 || tender.due > 0) && (
              <p className="flex justify-between text-sm font-bold" aria-live="polite">
                <span>{tender.change > 0 ? 'Change to give' : 'Left on credit'}</span>
                <span id="pos-due-amt" className="font-mono tabular-nums">
                  {currencySymbol} {formatAmount(tender.change || tender.due)}
                </span>
              </p>
            )}
          </fieldset>

          {(checkoutError || tender.error) && (
            <p role="alert" className="p-2.5 rounded-xl border border-danger/40 bg-danger/10 text-danger text-xs font-medium">
              {checkoutError || tender.error}
            </p>
          )}
          {pending && !saving && (
            <button
              type="button"
              className="btn btn-ghost text-xs"
              onClick={() => {
                if (!window.confirm('Check Daily Sales first: this bill may already be saved. Stop retrying it?')) return;
                sessionStorage.removeItem(PENDING_KEY);
                setPending(null);
                setCheckoutError('');
              }}
            >
              I checked Daily Sales: stop retrying
            </button>
          )}

          {lastSale && (
            <div role="status" className="p-2.5 rounded-xl bg-success/15 border border-success/40 text-text text-xs flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 shrink-0 text-success" aria-hidden />
                <span>
                  Saved {lastSale.invoiceNo}
                  {lastSale.changeAmount ? ` · change ${currencySymbol}${formatAmount(lastSale.changeAmount)}` : ''}
                </span>
              </span>
              <button type="button" onClick={() => onPrintInvoice(toPrintData(lastSale))} className="btn btn-secondary text-xs">
                Print
              </button>
            </div>
          )}

          <div className="space-y-2 pt-1">
            <button
              id="btn-checkout-print"
              type="button"
              onClick={handleGenerateBill}
              disabled={saving || (!pending && cart.length === 0)}
              className="w-full btn text-primary-foreground bg-success border border-success hover:brightness-105 min-h-12 rounded-2xl text-sm"
            >
              <Printer className="w-4 h-4" aria-hidden />
              <span>{saving ? 'Saving…' : pending ? 'Retry saving this bill' : 'Save bill and print'}</span>
              <kbd className="font-mono text-xs border border-current rounded px-1">F9</kbd>
            </button>

            <button
              id="btn-whatsapp-bill"
              type="button"
              onClick={handleSendWhatsAppBill}
              disabled={!lastSale}
              className="w-full btn btn-secondary min-h-11 rounded-2xl text-xs"
            >
              <Send className="w-3.5 h-3.5" aria-hidden />
              <span>Send saved receipt on WhatsApp</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
