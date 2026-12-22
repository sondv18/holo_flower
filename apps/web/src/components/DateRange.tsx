// SPDX-License-Identifier: GPL-3.0-or-later
import { daysAgoIso, monthStartIso, todayIso } from '../lib/format.ts';
import { Button, Input } from './ui.tsx';
import { t } from '../lib/i18n.ts';

export interface Range {
  from: string;
  to: string;
}
export const todayRange = (): Range => ({ from: todayIso(), to: todayIso() });

export function DateRange({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
  const presets: [string, () => Range][] = [
    [t('Hôm nay'), () => todayRange()],
    [t('Hôm qua'), () => ({ from: daysAgoIso(1), to: daysAgoIso(1) })],
    [t('{n} ngày', { n: 7 }), () => ({ from: daysAgoIso(6), to: todayIso() })],
    [t('Tháng này'), () => ({ from: monthStartIso(), to: todayIso() })],
    [t('{n} ngày', { n: 30 }), () => ({ from: daysAgoIso(29), to: todayIso() })],
  ];
  return (
    <div className="flex w-full min-w-0 flex-col gap-2 lg:w-auto lg:flex-row lg:flex-wrap lg:items-center">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1 lg:w-40 lg:flex-none">
          <Input type="date" value={value.from} max={value.to} onChange={(e) => e.target.value && onChange({ ...value, from: e.target.value })} />
        </div>
        <span className="text-slate-400">→</span>
        <div className="min-w-0 flex-1 lg:w-40 lg:flex-none">
          <Input type="date" value={value.to} min={value.from} onChange={(e) => e.target.value && onChange({ ...value, to: e.target.value })} />
        </div>
      </div>
      {/* Điện thoại: các nút chọn nhanh nằm một hàng, vuốt ngang */}
      <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-0.5 lg:mx-0 lg:flex-wrap lg:overflow-visible lg:p-0">
        {presets.map(([label, f]) => (
          <Button key={label} size="sm" variant="outline" className="shrink-0" onClick={() => onChange(f())}>
            {label}
          </Button>
        ))}
      </div>
    </div>
  );
}

export const rangeQs = (r: Range) => `from=${r.from}&to=${r.to}`;
