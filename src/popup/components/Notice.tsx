// src/popup/components/Notice.tsx
//
// Shared inline notice used across wallet pages (Send / Add token / …). A
// hairline box with a status icon, a title and a plain body. Tone colours the
// icon only, so the text keeps full contrast.

import type { ReactNode } from "react";

type NoticeTone = "warning" | "danger" | "success";

type NoticeProps = {
  tone: NoticeTone;
  title: string;
  children: ReactNode;
};

function CheckIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M20 6L9 17l-5-5" />
    </svg>
  );
}

function AlertIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
      <path d="M10.3 3.9L2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
    </svg>
  );
}

export function Notice({ tone, title, children }: NoticeProps) {
  return (
    <section className={`notice notice--${tone}`}>
      <span className="notice__icon">
        {tone === "success" ? <CheckIcon /> : <AlertIcon />}
      </span>
      <div className="notice__body">
        <strong>{title}</strong>
        <div>{children}</div>
      </div>
    </section>
  );
}

export default Notice;
