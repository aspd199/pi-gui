import type { ButtonHTMLAttributes } from 'react';

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string;
  active?: boolean;
};

export function IconButton({ label, active, className, ...rest }: Props) {
  const classes = ['icon-btn', active ? 'is-active' : '', className ?? ''].filter(Boolean).join(' ');
  return <button type="button" className={classes} title={label} aria-label={label} {...rest} />;
}
