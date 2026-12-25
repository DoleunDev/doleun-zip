import type { LucideIcon, LucideProps } from 'lucide-react';

const ICON_PROPS = {
  size: 16,
  strokeWidth: 1.5,
  'aria-hidden': true,
} as const;

export function Icon({ icon: IconComponent, ...props }: { icon: LucideIcon } & LucideProps) {
  return <IconComponent {...ICON_PROPS} {...props} />;
}
