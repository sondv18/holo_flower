// SPDX-License-Identifier: GPL-3.0-or-later
/** Biểu tượng HOLO Flower (bông hoa 5 cánh), dùng ở màn đăng nhập và thanh menu. */
export function FlowerMark({ className = 'h-5 w-5' }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden="true">
      <g fill="currentColor">
        <circle cx="32" cy="15" r="9" />
        <circle cx="45.3" cy="24.7" r="9" />
        <circle cx="40.2" cy="40.3" r="9" />
        <circle cx="23.8" cy="40.3" r="9" />
        <circle cx="18.7" cy="24.7" r="9" />
      </g>
      <circle cx="32" cy="29" r="7" fill="#fbbf24" />
    </svg>
  );
}
