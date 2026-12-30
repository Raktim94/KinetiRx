import React from 'react';
import { ArrowRight, ShoppingBag, Search } from 'lucide-react';
import type { DailyRegister, ExpenseRecord, InvoiceConfig, MarketingCampaign, Medicine, NeededMedOrder, OPDVisit, PatientDue, PatientRecord, SalesRecord, TabType } from '../../types';
import { getPastNDays, getTodayISODate } from '../../utils/dateUtils';
import { getCurrencySymbol, CURRENCY_OPTIONS } from '../../utils/currency';
import { dashboardSales, dailyTrend, inventoryAttention, paymentTotals, expectedDrawerCash } from '../../utils/dashboardMetrics';
import { getRegion } from '../../utils/region';
import './DashboardTab.css';

interface DashboardTabProps {
  invoiceConfig?: InvoiceConfig;
  medicines: Medicine[];
  salesHistory?: SalesRecord[];
  sales?: SalesRecord[];
  dailyRegister?: DailyRegister;
  expenses?: ExpenseRecord[];
  patientsDue?: (PatientDue | PatientRecord)[];
  neededMeds?: NeededMedOrder[];
  opdVisits?: OPDVisit[];
  marketingCampaigns?: MarketingCampaign[];
  drawerCash?: number;
  totalSoldUnits?: number;
  onOpenUniversalModal?: (type: any) => void;
  onOpenExpiryDetails?: () => void;
  onOpenRevisitDetails?: () => void;
  onOpenSalesDetails?: () => void;
  onOpenDueDetails?: () => void;
  onOpenCashDetails?: () => void;
  onOpenStockDetails?: () => void;
  onOpenAIFinder?: () => void;
  onNavigateTab?: (tab: TabType) => void;
  onNavigateToTab?: (tab: any) => void;
}

export const DashboardTab: React.FC<DashboardTabProps> = ({
  invoiceConfig, medicines = [], salesHistory = [], sales = [], dailyRegister,
  expenses = [], patientsDue = [], neededMeds = [], opdVisits = [],
  drawerCash: propDrawerCash, onOpenUniversalModal, onOpenExpiryDetails,
  onOpenRevisitDetails, onOpenSalesDetails, onOpenDueDetails, onOpenCashDetails,
  onOpenStockDetails, onOpenAIFinder, onNavigateTab, onNavigateToTab,
}) => {
  const today = getTodayISODate();
  const allSales = salesHistory.length ? salesHistory : sales;
  const { rows, total, currentRegister } = dashboardSales(allSales, dailyRegister, today);
  const stock = inventoryAttention(medicines, today);
  const navigate = onNavigateTab || onNavigateToTab;
  const open = (handler: (() => void) | undefined, modal: string, tab: TabType) => () => {
    if (handler) handler();
    else if (onOpenUniversalModal) onOpenUniversalModal(modal);
    else navigate?.(tab);
  };
  const canOpen = (handler?: () => void) => !!(handler || onOpenUniversalModal || navigate);
  const currency = invoiceConfig?.currency?.trim() || 'INR';
  const code = CURRENCY_OPTIONS.find(c => c.code === currency.toUpperCase() || c.symbol === currency)?.code
    ?? (/^[A-Za-z]{3}$/.test(currency) ? currency.toUpperCase() : undefined);
  const money = (value: number) => {
    if (code) {
      try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: code, currencyDisplay: 'code' }).format(value); } catch { /* Retain legacy custom currency labels. */ }
    }
    return `${getCurrencySymbol(currency)} ${new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value)}`;
  };
  const number = (value: number) => new Intl.NumberFormat().format(value);
  const dateLabel = (iso: string, options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }) => {
    const [y, m, d] = iso.split('-').map(Number);
    return new Intl.DateTimeFormat(undefined, options).format(new Date(y, m - 1, d || 1));
  };
  const due = patientsDue.reduce((sum, p) => sum + Math.max(0, Number('dueAmount' in p && p.dueAmount !== undefined ? p.dueAmount : 'totalDue' in p ? p.totalDue : p.due) || 0), 0);
  const dueCount = patientsDue.filter(p => Number('dueAmount' in p && p.dueAmount !== undefined ? p.dueAmount : 'totalDue' in p ? p.totalDue : p.due) > 0).length;
  // Keep estimated cash separate from a physical count and preserve negative balances.
  const drawerCash = propDrawerCash ?? expectedDrawerCash(currentRegister);
  const payments = paymentTotals(rows);
  const trend = dailyTrend(allSales, expenses, getPastNDays(7), today, dailyRegister);
  const revisits = opdVisits.filter(o => o.rvdate && o.rvdate >= today);
  const expiryRows = [...stock.expired, ...stock.expiring].sort((a, b) => a.expiry.localeCompare(b.expiry));
  const saleAction = open(onOpenSalesDetails, 'today_sales', 'daily-sales');
  const expiryAction = open(onOpenExpiryDetails, 'expiry', 'inventory');
  const stockAction = onOpenStockDetails || (() => navigate ? navigate('inventory') : onOpenUniversalModal?.('stock_skus'));
  const button = (label: string, value: string, detail: string, onClick: () => void, disabled: boolean, id: string) => (
    <button type="button" id={id} className="dashboard-metric" onClick={onClick} disabled={disabled}>
      <span>{label}</span><strong>{value}</strong><span className="dashboard-muted">{detail}</span>
    </button>
  );
  return (
    <div className="pharmacy-dashboard">
      <header className="dashboard-header">
        <div><h1>Pharmacy overview</h1><p className="dashboard-muted"><time dateTime={today}>{dateLabel(today, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</time></p></div>
        <div className="dashboard-actions">
          {onOpenAIFinder && <button type="button" id="btn-dash-ai-assistant" className="dashboard-secondary" onClick={onOpenAIFinder}><Search size={18} aria-hidden="true" />Search with AI</button>}
          <button type="button" id="btn-dash-open-pos" className="dashboard-primary" disabled={!navigate} onClick={() => navigate?.('pos')}><ShoppingBag size={18} aria-hidden="true" />New sale</button>
        </div>
      </header>

      {dailyRegister?.date && dailyRegister.date !== today && <p className="dashboard-notice" role="status">The cash register is dated {dateLabel(dailyRegister.date, { year: 'numeric', month: 'short', day: 'numeric' })}. Today’s figures exclude that register. <button type="button" onClick={() => navigate?.('daily-sales')} disabled={!navigate}>Review register</button></p>}

      <section className="dashboard-summary" aria-label="Pharmacy totals">
        {button('Sales today', money(total), `${number(rows.length)} recorded ${rows.length === 1 ? 'sale' : 'sales'}`, saleAction, !canOpen(onOpenSalesDetails), 'dash-kpi-sales')}
        {button('Customer balances', money(due), `${number(dueCount)} ${dueCount === 1 ? 'customer' : 'customers'} with outstanding balances`, open(onOpenDueDetails, 'total_due', 'due-khata'), !canOpen(onOpenDueDetails), 'dash-kpi-due')}
        {button('Expected drawer cash', drawerCash === undefined ? (currentRegister?.unrecordedPayments ? 'Unavailable' : 'Register not open') : money(drawerCash), drawerCash === undefined ? (currentRegister?.unrecordedPayments ? 'Some sales today have no payment record. Count the drawer.' : 'Open today’s register to reconcile cash') : 'Register estimate, before a physical count', onOpenCashDetails || (() => navigate?.('daily-sales')), !(onOpenCashDetails || navigate), 'dash-kpi-cash')}
      </section>

      <div className="dashboard-workspace">
        <section className="dashboard-section" aria-labelledby="stock-attention-heading">
          <div className="dashboard-section-heading"><h2 id="stock-attention-heading">Stock needing attention</h2><button type="button" className="dashboard-link" onClick={stockAction} disabled={!canOpen(onOpenStockDetails)}>Open inventory <ArrowRight size={16} aria-hidden="true" /></button></div>
          <dl className="dashboard-stock-counts">
            <div><dt>Expired</dt><dd>{number(stock.expired.length)}</dd></div>
            <div><dt>Expires within {getRegion().expiryWarningDays} days</dt><dd>{number(stock.expiring.length)}</dd></div>
            <div><dt>Out of stock</dt><dd>{number(stock.out.length)}</dd></div>
            <div><dt>Low stock</dt><dd>{number(stock.low.length)}</dd></div>
          </dl>
          <p className="dashboard-muted">Low stock: more than 0, up to the item’s reorder point (store default {getRegion().reorderPoint} packs). Services and untracked items excluded.</p>
          {(() => {
            const needed = [...stock.low, ...stock.out];
            const noSupplier = needed.filter(m => !m.dist && !m.distributor).length;
            const noLead = needed.filter(m => m.leadTimeDays === undefined).length;
            const longest = Math.max(0, ...needed.map(m => m.leadTimeDays ?? 0));
            return <>
              {noSupplier > 0 && <p className="dashboard-notice">{number(noSupplier)} low or out of stock {noSupplier === 1 ? 'item has' : 'items have'} no supplier recorded.</p>}
              {needed.length > 0 && <p className="dashboard-muted">{longest > 0 ? `Longest supplier lead time among them: ${number(longest)} days. ` : ''}{noLead > 0 ? `Lead time not recorded for ${number(noLead)}.` : ''}</p>}
            </>;
          })()}
          {stock.missingExpiry.length > 0 && <p className="dashboard-notice">{number(stock.missingExpiry.length)} stocked {stock.missingExpiry.length === 1 ? 'item needs' : 'items need'} a valid expiry date. <button type="button" onClick={stockAction} disabled={!canOpen(onOpenStockDetails)}>Review items</button></p>}
          {expiryRows.length ? <>
            <ul className="dashboard-batch-list">{expiryRows.slice(0, 5).map(m => <li key={m.id}>
              <div><strong>{m.name}</strong><span className="dashboard-muted">Batch {m.batch || 'not recorded'} · {number(m.stock)} packs</span></div>
              <div><span className={m.expiry.slice(0, 7) < today.slice(0, 7) ? 'dashboard-expired' : ''}>{m.expiry.slice(0, 7) < today.slice(0, 7) ? 'Expired' : 'Expires'} {dateLabel(`${m.expiry.slice(0, 7)}-01`, { month: 'short', year: 'numeric' })}</span></div>
            </li>)}</ul>
            <div className="dashboard-actions"><button type="button" id="dash-expiry-alert-card" className="dashboard-link" onClick={expiryAction} disabled={!canOpen(onOpenExpiryDetails)}>Review all {number(expiryRows.length)} expiry alerts <ArrowRight size={16} aria-hidden="true" /></button></div>
          </> : <p className="dashboard-empty">{stock.items.length ? 'No stocked batches expire in the next six months.' : 'No tracked medicines yet.'}</p>}
          {(stock.low.length > 0 || stock.out.length > 0) && <button type="button" className="dashboard-secondary" onClick={() => navigate?.('medicine-orders')} disabled={!navigate}>Review medicine orders</button>}
        </section>

        <aside className="dashboard-section" aria-labelledby="counter-heading">
          <h2 id="counter-heading">At the counter</h2>
          <h3>Payments recorded today</h3>
          {payments.length ? <dl className="dashboard-payment-list">{payments.map(p => <div key={p.name}><dt>{p.name}</dt><dd>{money(p.value)}</dd></div>)}</dl> : <p className="dashboard-empty">No sale payments recorded today.</p>}
          <p className="dashboard-muted">Paid amounts from today’s sales. Outstanding customer balances and opening cash are separate.</p>
          <h3>Next tasks</h3>
          <button type="button" id="dash-revisit-alert-card" className="dashboard-task" onClick={open(onOpenRevisitDetails, 'revisits', 'opd')} disabled={!canOpen(onOpenRevisitDetails)}><span>Upcoming follow-up visits</span><strong>{number(revisits.length)}</strong></button>
          <button type="button" className="dashboard-task" onClick={() => navigate?.('medicine-orders')} disabled={!navigate}><span>Medicine order records</span><strong>{number(neededMeds.length)}</strong></button>
        </aside>
      </div>

      <section className="dashboard-section" aria-labelledby="sales-trend-heading">
        <div className="dashboard-section-heading"><div><h2 id="sales-trend-heading">Sales and expenses</h2><p className="dashboard-muted">Last seven calendar days · {code || currency}</p></div><button type="button" className="dashboard-link" onClick={saleAction} disabled={!canOpen(onOpenSalesDetails)}>View sales <ArrowRight size={16} aria-hidden="true" /></button></div>
        <table className="dashboard-trend"><caption className="sr-only">Daily recorded sales and expenses for the last seven days</caption><thead><tr><th scope="col">Date</th><th scope="col">Sales</th><th scope="col">Expenses</th></tr></thead><tbody>{trend.map(day => <tr key={day.date}><th scope="row"><time dateTime={day.date}>{dateLabel(day.date)}</time>{day.date === today && <span className="dashboard-today">Today</span>}</th><td>{money(day.sales)}</td><td>{money(day.expenses)}</td></tr>)}</tbody></table>
      </section>
    </div>
  );
};
