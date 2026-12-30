import React, { useState } from 'react';
import { CollectDueModal } from '../modals/CollectDueModal';
import {
  CreditCard,
  Download,
  HandCoins,
  MessageCircle,
  Phone,
  Search,
  User,
} from 'lucide-react';
import { InvoiceConfig, PatientRecord } from '../../types';
import { formatPatientId, stripPatientIdPrefix } from '../../utils/patientUtils';
import { exportToCSV, formatWhatsAppPhone } from '../../utils/exportCsv';
import { getCurrencySymbol } from '../../utils/currency';
import { formatAmount, getRegion } from '../../utils/region';

interface DueKhataTabProps {
  invoiceConfig?: InvoiceConfig;
  patientsDue: PatientRecord[];
  /** Reload balances after the server has recorded a payment. */
  onCollected: () => void;
  shopName: string;
  shopPhone: string;
}

export const DueKhataTab: React.FC<DueKhataTabProps> = ({
  invoiceConfig,
  patientsDue,
  onCollected,
  shopName,
  shopPhone,
}) => {
  const [search, setSearch] = useState('');
  const currencySymbol = getCurrencySymbol(invoiceConfig?.currency);

  const filtered = patientsDue.filter(
    p =>
      p.name.toLowerCase().includes(search.toLowerCase()) ||
      stripPatientIdPrefix(p.id).toLowerCase().includes(stripPatientIdPrefix(search).toLowerCase()) ||
      p.phone.includes(search)
  );

  const totalDueSum = patientsDue.reduce((sum, p) => sum + p.totalDue, 0);

  const handleSendWhatsAppReminder = (p: PatientRecord) => {
    const formatted = formatWhatsAppPhone(p.phone);
    if (!formatted) {
      alert(`Invalid phone number for ${p.name}`);
      return;
    }
    const msg = `Dear ${p.name},\nThis is a gentle payment reminder from ${shopName} that your pending account due balance is ${currencySymbol}${formatAmount(p.totalDue)} (Ref: ${formatPatientId(p.id)}).\nKindly clear your dues at your convenience.\nHelpline: ${shopPhone}\nThank you!`;
    const url = `https://api.whatsapp.com/send?phone=${formatted}&text=${encodeURIComponent(msg)}`;
    window.open(url, '_blank');
  };

  const [collecting, setCollecting] = useState<PatientRecord | null>(null);
  const [notice, setNotice] = useState('');

  const handleExportCSV = () => {
    exportToCSV(
      'patient_due_register',
      ['Patient ID', 'Patient Name', 'Phone', 'Address', 'Doctor Reference', 'Reason', 'Last Date', `Total Due (${getRegion().currency})`],
      patientsDue.map(p => [
        formatPatientId(p.id),
        p.name,
        p.phone,
        p.addr || '',
        p.doc || '',
        p.reason,
        p.lastDate,
        formatAmount(p.totalDue),
      ])
    );
  };

  return (
    <div className="space-y-6">
      {collecting && (
        <CollectDueModal
          account={collecting}
          currencySymbol={currencySymbol}
          onClose={() => setCollecting(null)}
          onCollected={message => {
            setNotice(message);
            onCollected();
          }}
        />
      )}
      {notice && (
        <p role="status" className="p-3 rounded-2xl border border-success/40 bg-success/15 text-sm text-text">{notice}</p>
      )}
      {/* Header Bar */}
      <div className="p-6 rounded-3xl bg-surface backdrop-blur-xl border border-border shadow-xl flex justify-between items-center flex-wrap gap-4 text-text">
        <div>
          <h3 className="text-base font-bold text-text flex items-center gap-2">
            <div className="w-8 h-8 rounded-xl bg-danger/10 border border-danger/30 flex items-center justify-center text-danger">
              <CreditCard className="w-4 h-4" />
            </div>
            <span>Patient Due Register</span>
          </h3>
          <p className="text-xs text-text-muted mt-1">
            Track customer credit balances, send instant WhatsApp reminders, and collect settlements.
          </p>
        </div>

        <div className="flex items-center gap-3 flex-wrap">
          <div className="bg-danger/10 border border-danger/30 px-3.5 py-2 rounded-2xl text-xs font-bold text-danger backdrop-blur-md">
            Total Outstanding: <span className="font-mono text-sm text-danger">{currencySymbol} {formatAmount(totalDueSum)}</span>
          </div>

          <button
            onClick={handleExportCSV}
            className="bg-success hover:brightness-105 text-primary-foreground font-bold px-3.5 py-2 rounded-2xl text-xs flex items-center gap-1.5 shadow-lg transition cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export Excel</span>
          </button>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-text-muted absolute left-3 top-3" />
            <input
              type="text"
              id="due-search"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search name, ID, phone..."
              className="pl-9 pr-3 py-2 bg-surface border border-border rounded-2xl text-xs w-56 text-text placeholder:text-text-muted outline-none focus:border-primary backdrop-blur-md"
            />
          </div>
        </div>
      </div>

      {/* Due table */}
      <div className="bg-surface backdrop-blur-xl border border-border rounded-3xl shadow-xl overflow-hidden text-xs text-text">
        <div tabIndex={0} className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead className="bg-surface-elevated border-b border-border text-[11px] font-semibold text-text-muted uppercase backdrop-blur-md">
              <tr>
                <th className="p-3.5">Patient Name & ID</th>
                <th className="p-3.5">Phone & Address</th>
                <th className="p-3.5">Doctor / Reference</th>
                <th className="p-3.5">Reason For Due</th>
                <th className="p-3.5">Last Transaction</th>
                <th className="p-3.5 text-danger font-bold">Total Due ({currencySymbol})</th>
                <th className="p-3.5 text-center">Fast Actions</th>
              </tr>
            </thead>
            <tbody id="due-khata-rows" className="divide-y divide-border text-text">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-8 text-center text-text-muted">
                    No pending due records found.
                  </td>
                </tr>
              ) : (
                filtered.map(p => (
                  <tr key={p.id} className="hover:bg-surface transition">
                    <td className="p-3.5">
                      <span className="font-bold text-text block">{p.name}</span>
                      <span className="text-[10px] text-primary font-mono font-bold">{formatPatientId(p.id)}</span>
                    </td>
                    <td className="p-3.5">
                      <span className="font-mono block text-text-muted font-semibold">{p.phone}</span>
                      <span className="text-[10px] text-text-muted">{p.addr || 'Local Area'}</span>
                    </td>
                    <td className="p-3.5 text-text-muted font-medium">{p.doc || 'Self Prescribed'}</td>
                    <td className="p-3.5 text-text-muted">{p.reason}</td>
                    <td className="p-3.5 text-text-muted font-mono">{p.lastDate}</td>
                    <td className="p-3.5 font-extrabold text-danger font-mono text-sm">
                      {currencySymbol} {formatAmount(p.totalDue)}
                    </td>
                    <td className="p-3.5 text-center">
                      <div className="flex items-center justify-center gap-2">
                        <button
                          onClick={() => handleSendWhatsAppReminder(p)}
                          className="bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-800 dark:text-emerald-300 border border-emerald-500/30 px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition backdrop-blur-sm cursor-pointer"
                        >
                          <MessageCircle className="w-3.5 h-3.5 text-emerald-800 dark:text-emerald-400" /> Remind
                        </button>
                        <button
                          onClick={() => setCollecting(p)}
                          className="bg-danger/10 hover:bg-danger/15 text-danger border border-danger/30 px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition backdrop-blur-sm cursor-pointer"
                        >
                          <HandCoins className="w-3.5 h-3.5" /> Collect
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
