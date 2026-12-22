// The `// simpl` brand lockup. Inline SVG mark + live text, colored by tokens so
// it follows the theme. Same mark as the dashboard's SimplLogo.
export function SimplLogo({ size = "md" }: { size?: "md" | "lg" }) {
  return (
    <span className={`simpl-logo simpl-logo--${size}`} role="img" aria-label="simpl">
      <svg viewBox="0 0 22 18" fill="none" aria-hidden="true">
        <path
          d="M3 15.5 9 2.5M12.5 15.5l6-13"
          stroke="var(--accent)"
          strokeWidth="3.4"
          strokeLinecap="round"
        />
      </svg>
      <span aria-hidden="true">simpl</span>
    </span>
  );
}
