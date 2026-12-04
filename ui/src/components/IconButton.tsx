import type { ButtonHTMLAttributes, ReactNode } from 'react';

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string;
  active?: boolean;
  children?: ReactNode;
};

export function IconButton({ label, active, className, children, ...rest }: Props) {
  const classes = ['icon-btn', active ? 'is-active' : '', className ?? ''].filter(Boolean).join(' ');
  return (
    <button type="button" className={classes} title={label} aria-label={label} {...rest}>
      {children}
    </button>
  );
}
