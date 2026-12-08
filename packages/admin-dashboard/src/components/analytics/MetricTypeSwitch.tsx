import React from 'react';
import { type DailyMetricType } from '../../lib/analyticsProfiles';

export interface MetricTypeSwitchProps {
  value: DailyMetricType;
  onChange: (value: DailyMetricType) => void;
  className?: string;
}

export const MetricTypeSwitch: React.FC<MetricTypeSwitchProps> = ({
  value,
  onChange,
  className = '',
}) => {
  return (
    <div
      role="group"
      aria-label="Pilihan satuan metrik grafik"
      className={`inline-flex p-0.5 rounded-xl bg-fill-1 border border-divider text-xs ${className}`.trim()}
    >
      <button
        type="button"
        onClick={() => onChange('revenue')}
        aria-pressed={value === 'revenue'}
        className={`px-2.5 py-1.5 rounded-lg font-bold transition duration-150 cursor-pointer ${
          value === 'revenue'
            ? 'bg-surface text-accent shadow-xs ring-1 ring-accent/20'
            : 'text-ink-2 hover:text-ink'
        }`}
      >
        Nilai Booking (Rp)
      </button>
      <button
        type="button"
        onClick={() => onChange('bookings')}
        aria-pressed={value === 'bookings'}
        className={`px-2.5 py-1.5 rounded-lg font-bold transition duration-150 cursor-pointer ${
          value === 'bookings'
            ? 'bg-surface text-accent shadow-xs ring-1 ring-accent/20'
            : 'text-ink-2 hover:text-ink'
        }`}
      >
        Treatment (Pax)
      </button>
    </div>
  );
};
