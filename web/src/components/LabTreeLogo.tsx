export function LabTreeLogo({ className = 'h-7 w-7' }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <rect width="64" height="64" rx="16" fill="#111827" />
      <path d="M32 50V35" stroke="#9CA3AF" strokeWidth="3.6" strokeLinecap="round" />
      <path d="M32 36C32 30 23 30 21 23" stroke="#6B7280" strokeWidth="3.2" strokeLinecap="round" />
      <path d="M32 36C32 27 43 27 43 18" stroke="#4E9553" strokeWidth="3.8" strokeLinecap="round" />
      <circle cx="32" cy="50" r="4" fill="#F9FAFB" />
      <circle cx="21" cy="21" r="4.2" fill="#1F2937" stroke="#E06C65" strokeWidth="2.6" />
      <circle cx="43" cy="17" r="8.5" fill="#4E9553" fillOpacity="0.22" />
      <circle cx="43" cy="17" r="4.8" fill="#52C466" stroke="#FFFFFF" strokeWidth="2" />
    </svg>
  );
}
