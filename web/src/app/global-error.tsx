"use client";

/** Replaces the root layout when it fails, so it carries its own minimal styles (no globals.css here). */
export default function GlobalError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, minHeight: "100vh", display: "grid", placeItems: "center", background: "#f6f4f0", color: "#1c1915", fontFamily: "ui-sans-serif, system-ui, sans-serif" }}>
        <title>Arcatic Inventory</title>
        <div style={{ maxWidth: 420, padding: 24, textAlign: "center" }}>
          <svg viewBox="0 0 120 90" width="120" height="90" aria-hidden style={{ marginBottom: 24 }}>
            <polygon points="20,40 84,40 100,30 36,30" fill="#ddbf98" />
            <polygon points="84,40 100,30 100,74 84,84" fill="#ad845b" />
            <rect x="20" y="40" width="64" height="44" fill="#c9a27a" />
            <rect x="47" y="40" width="10" height="11" fill="#ebdcc0" />
          </svg>
          <h1 style={{ fontSize: 24, fontWeight: 500, margin: "0 0 8px" }}>Arcatic couldn&apos;t start</h1>
          <p style={{ fontSize: 15, lineHeight: "22px", color: "#6f675c", margin: "0 0 24px" }}>Something failed before the page could load. Try again in a moment</p>
          <button onClick={() => retry()} style={{ height: 36, padding: "0 16px", borderRadius: 10, border: 0, background: "#1c1915", color: "#fff", fontSize: 14, cursor: "pointer" }}>Try again</button>
        </div>
      </body>
    </html>
  );
}
