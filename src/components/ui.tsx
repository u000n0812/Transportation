import Link from 'next/link';
import type { ShipmentStatus } from '@/server/db/schema';
import { STATUS_LABELS } from '@/server/modules/shipments/state-machine';

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
      <div>
        <h1 className="text-xl font-bold">{title}</h1>
        {subtitle && <p className="mt-0.5 text-sm text-slate-500">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

const TONES = {
  gray: 'bg-slate-100 text-slate-700',
  blue: 'bg-blue-100 text-blue-800',
  green: 'bg-emerald-100 text-emerald-800',
  amber: 'bg-amber-100 text-amber-800',
  red: 'bg-rose-100 text-rose-800',
  violet: 'bg-violet-100 text-violet-800',
} as const;
export type Tone = keyof typeof TONES;

export function Badge({ children, tone = 'gray' }: { children: React.ReactNode; tone?: Tone }) {
  return <span className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${TONES[tone]}`}>{children}</span>;
}

const STATUS_TONE: Partial<Record<ShipmentStatus, Tone>> = {
  INBOUND_PENDING: 'amber',
  INBOUND_CONFIRMED: 'blue',
  ARRIVED_AT_HUB: 'blue',
  INSPECTION_PENDING: 'amber',
  INSPECTED_DAMAGED: 'red',
  STORED: 'blue',
  BOOKING_AVAILABLE: 'violet',
  BOOKED: 'violet',
  ALLOCATED: 'blue',
  LOADING: 'blue',
  OUT_FOR_DELIVERY: 'blue',
  ARRIVED: 'blue',
  INSTALLING: 'blue',
  DELIVERED: 'green',
  DELIVERY_FAILED: 'red',
  CANCELLED: 'gray',
  CLAIM_OPEN: 'red',
  CLAIM_RESOLVED: 'green',
};

export function StatusBadge({ status }: { status: ShipmentStatus }) {
  return <Badge tone={STATUS_TONE[status] ?? 'gray'}>{STATUS_LABELS[status]}</Badge>;
}

export function Stat({ label, value, hint, tone }: { label: string; value: React.ReactNode; hint?: string; tone?: 'red' | 'amber' }) {
  return (
    <div className="card">
      <div className="text-xs font-medium text-slate-500">{label}</div>
      <div className={`mt-1 text-2xl font-bold ${tone === 'red' ? 'text-rose-600' : tone === 'amber' ? 'text-amber-600' : ''}`}>{value}</div>
      {hint && <div className="mt-0.5 text-xs text-slate-400">{hint}</div>}
    </div>
  );
}

export function SampleNotice({ children }: { children?: React.ReactNode }) {
  return (
    <div role="note" className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
      {children ?? '표시되는 수치·가격·인원은 실제 운영 데이터가 아닌 SAMPLE(가정값)입니다.'}
    </div>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">{children}</div>;
}

export function NavLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className="whitespace-nowrap rounded-md px-2 py-1 text-sm text-slate-600 hover:bg-slate-100 hover:text-slate-900">
      {children}
    </Link>
  );
}

export const pct = (v: number | null | undefined, digits = 0) => (v === null || v === undefined ? '-' : `${(v * 100).toFixed(digits)}%`);
export const krw = (v: number | null | undefined) => (v === null || v === undefined ? '-' : `${new Intl.NumberFormat('ko-KR').format(v)}원`);
export const num = (v: number | null | undefined, digits = 1) => (v === null || v === undefined ? '-' : Number(v).toFixed(digits));
