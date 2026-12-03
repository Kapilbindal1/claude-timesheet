const LOGO = `<svg class="logo" viewBox="0 0 512 512" aria-hidden="true">
<rect width="512" height="512" rx="112" fill="#0F766E"/>
<rect x="96" y="112" width="248" height="296" rx="28" fill="#CCFBF1"/>
<rect x="96" y="112" width="248" height="64" rx="28" fill="#99F6E4"/>
<rect x="96" y="148" width="248" height="28" fill="#99F6E4"/>
<g stroke="#5EEAD4" stroke-width="10" stroke-linecap="round"><line x1="128" y1="224" x2="232" y2="224"/><line x1="128" y1="272" x2="208" y2="272"/><line x1="128" y1="320" x2="196" y2="320"/><line x1="128" y1="368" x2="184" y2="368"/></g>
<circle cx="330" cy="330" r="110" fill="#0F766E"/><circle cx="330" cy="330" r="92" fill="#fff"/>
<g stroke="#0F766E" stroke-width="16" stroke-linecap="round"><line x1="330" y1="330" x2="330" y2="272"/><line x1="330" y1="330" x2="370" y2="352"/></g>
<circle cx="330" cy="330" r="12" fill="#0F766E"/></svg>`;

const MARKS = {
  ok: '<path d="M7 12.5l3.2 3.2L17 9" />',
  cancel: '<path d="M8 8l8 8M16 8l-8 8" />',
  error: '<path d="M12 7v6M12 16.5v.5" />',
};

const CSS = `
:root{color-scheme:light dark;--bg:#F0FDFA;--card:#fff;--text:#134E4A;--muted:#4B6B68;--line:#CCFBF1}
@media (prefers-color-scheme:dark){:root{--bg:#0B1F1D;--card:#112B28;--text:#E6FFFA;--muted:#9CC9C2;--line:#1D3F3B}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--text);font:16px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:24px}
.card{width:100%;max-width:420px;background:var(--card);border:1px solid var(--line);border-radius:20px;padding:40px 32px 32px;text-align:center;box-shadow:0 12px 40px rgba(15,118,110,.08)}
.brand{display:flex;align-items:center;justify-content:center;gap:10px;font-weight:600;font-size:15px;color:var(--muted);margin-bottom:28px}
.logo{width:28px;height:28px}
.mark{width:64px;height:64px;border-radius:50%;display:grid;place-items:center;margin:0 auto 20px}
.mark svg{width:32px;height:32px;fill:none;stroke:#fff;stroke-width:2.6;stroke-linecap:round;stroke-linejoin:round}
.ok .mark{background:#0F766E}.cancel .mark{background:#64748B}.error .mark{background:#BE123C}
h1{font-size:22px;line-height:1.3;margin:0 0 10px}
p{margin:0;color:var(--muted)}
.next{margin-top:24px;padding-top:20px;border-top:1px solid var(--line);font-size:14px;color:var(--muted)}
`;

export function page(kind, title, text, next = 'You can close this tab and go back to Claude Code.') {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · Timesheet</title><style>${CSS}</style></head>
<body><main class="card ${kind}">
<div class="brand">${LOGO}<span>Timesheet for Claude Code</span></div>
<div class="mark"><svg viewBox="0 0 24 24" aria-hidden="true">${MARKS[kind]}</svg></div>
<h1>${title}</h1><p>${text}</p>
<p class="next">${next}</p>
</main></body></html>`;
}
