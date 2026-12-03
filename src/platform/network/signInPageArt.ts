export const SIGN_IN_PAGE_DARK = `:root{
  --bg:#0D181B;
  --line:#233A40;
  --ink:#EDE8DD;
  --ink-2:#A9B4AC;
  --ink-3:#869691;
  --terra:#DD4444;
  --claw:#7B3232;
  --h-main:#EDE8DD;
  --h-shade:#A89880;
  --ok:#3FBFA0;
  --warn:#E3AC4B;
  --err:#F07082;
  --sans:ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;
  --mono:ui-monospace,"SFMono-Regular",Menlo,Consolas,"Liberation Mono",monospace;
  color-scheme:dark;
}`

export const SIGN_IN_PAGE_LIGHT_SWITCH = `@media (prefers-color-scheme:light){
  :root{
    --bg:#FFFFFF;
    --line:#E2E6EA;
    --ink:#090D16;
    --ink-2:#434D56;
    --ink-3:#5C6770;
    --terra:#C53030;
    --claw:#7B2A2A;
    --h-main:#142327;
    --h-shade:#5B6E73;
    --ok:#0B6E57;
    --warn:#8A5600;
    --err:#B32438;
    color-scheme:light;
  }
}`

export const SIGN_IN_PAGE_STYLE_REST = `*{box-sizing:border-box}
html,body{margin:0;min-height:100%}
body{
  min-height:100dvh;
  padding:clamp(48px,15vh,144px) 24px 48px;
  font-family:var(--sans);
  background:var(--bg);
  color:var(--ink);
  -webkit-font-smoothing:antialiased;
  text-rendering:optimizeLegibility;
}
.sheet{
  width:100%;
  max-width:500px;
  margin:0 auto;
}
.t-ok{--tone:var(--ok)}
.t-warn{--tone:var(--warn)}
.t-err{--tone:var(--err)}
.brand{
  display:flex;
  align-items:center;
  gap:12px;
  padding-bottom:22px;
  margin-bottom:32px;
  border-bottom:2px solid var(--tone);
}
.hermes{display:block;flex:none}
.h-main{fill:var(--h-main)}
.h-shade{fill:var(--h-shade)}
.h-band{fill:var(--terra)}
.h-band-deep{fill:var(--claw)}
.wordmark{display:block;color:var(--ink);max-width:100%;height:auto}
h1{
  margin:0 0 8px;
  font-size:24px;
  font-weight:600;
  line-height:1.25;
  letter-spacing:-.02em;
  text-wrap:balance;
}
.lead{
  margin:0 0 28px;
  font-size:15px;
  line-height:1.55;
  color:var(--ink-2);
}
.facts{
  margin:0;
  border-top:1px solid var(--line);
  border-bottom:1px solid var(--line);
}
.row{
  display:grid;
  grid-template-columns:108px minmax(0,1fr);
  gap:8px 16px;
  padding:12px 0;
  align-items:baseline;
}
.row+.row{border-top:1px solid var(--line)}
dt{
  font-size:13px;
  font-weight:500;
  color:var(--ink-3);
}
dd{
  margin:0;
  font-size:14px;
  line-height:1.5;
  color:var(--ink);
  overflow-wrap:anywhere;
}
.status-val{
  display:inline-flex;
  align-items:center;
  gap:7px;
  font-weight:600;
  color:var(--tone);
}
.s-ico{display:block;flex:none}
.val-wrap{
  display:flex;
  flex-wrap:wrap;
  align-items:baseline;
  gap:4px 10px;
}
.meta{
  font-family:var(--mono);
  font-size:12.5px;
  color:var(--ink-3);
}
.code{
  font-family:var(--mono);
  font-size:13px;
  font-weight:500;
  color:var(--tone);
}
.detail{
  display:block;
  margin-top:4px;
  font-size:13.5px;
  line-height:1.5;
  color:var(--ink-2);
}
.next{
  margin:24px 0 0;
  font-size:14px;
  line-height:1.55;
  color:var(--ink-2);
}
.next code{
  font-family:var(--mono);
  font-size:13px;
  font-weight:600;
  color:var(--ink);
}
@media (max-width:440px){
  body{padding:36px 20px 40px}
  .brand{padding-bottom:18px;margin-bottom:24px}
  h1{font-size:21px}
  .row{grid-template-columns:1fr;gap:2px;padding:10px 0}
  .wordmark{width:120px}
}
@media (prefers-reduced-motion:reduce){
  *{animation:none!important;transition:none!important}
}
@media (forced-colors:active){
  .brand{border-bottom-color:Highlight}
  .facts,.row+.row{border-color:CanvasText}
}`

export const SIGN_IN_PAGE_HERMES =
  '<svg class="hermes" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 33 30" width="33" height="30" shape-rendering="crispEdges" aria-hidden="true"><path class="h-main" d="M0 0h6v1h-6zM1 1h10v1h-10zM17 1h6v1h-6zM4 2h10v1h-10zM16 2h9v1h-9zM2 3h3v1h-3zM7 3h8v1h-8zM16 3h1v1h-1zM23 3h3v1h-3zM2 4h7v1h-7zM11 4h5v1h-5zM25 4h2v1h-2zM3 5h9v1h-9zM14 5h2v1h-2zM26 5h1v1h-1zM3 6h3v1h-3zM9 6h4v1h-4zM14 6h2v1h-2zM3 7h7v1h-7zM12 7h1v1h-1zM14 7h2v1h-2zM5 8h7v1h-7zM14 8h1v1h-1zM28 8h5v1h-5zM6 9h1v1h-1zM9 9h4v1h-4zM26 9h4v1h-4zM6 10h5v1h-5zM12 10h2v1h-2zM25 10h4v1h-4zM7 11h6v1h-6zM22 11h3v1h-3zM27 11h3v1h-3zM21 12h1v1h-1zM28 12h2v1h-2zM9 13h2v1h-2zM18 13h3v1h-3zM29 13h1v1h-1zM11 14h2v1h-2zM15 14h4v1h-4zM23 14h2v1h-2zM28 14h1v1h-1zM10 15h2v1h-2zM14 15h3v1h-3zM22 15h3v1h-3zM26 15h1v1h-1zM28 15h2v1h-2zM9 16h2v1h-2zM13 16h2v1h-2zM19 16h1v1h-1zM22 16h8v1h-8zM8 17h2v1h-2zM13 17h1v1h-1zM22 17h8v1h-8zM7 18h2v1h-2zM11 18h3v1h-3zM17 18h1v1h-1zM19 18h12v1h-12zM9 19h6v1h-6zM18 19h10v1h-10zM10 20h1v1h-1zM13 20h2v1h-2zM19 20h10v1h-10zM12 21h3v1h-3zM20 21h7v1h-7zM10 22h5v1h-5zM21 22h7v1h-7zM13 23h1v1h-1zM22 23h6v1h-6zM12 24h2v1h-2zM18 24h1v1h-1zM24 24h4v1h-4zM12 25h2v1h-2zM18 25h2v1h-2zM26 25h2v1h-2zM11 26h2v1h-2zM17 26h3v1h-3zM18 27h3v1h-3zM20 28h2v1h-2zM21 29h1v1h-1z"/><path class="h-shade" d="M20 12h1v1h-1zM22 12h1v1h-1zM26 12h2v1h-2zM25 13h2v1h-2zM25 14h1v1h-1zM29 14h1v1h-1zM17 15h1v1h-1zM25 15h1v1h-1zM15 16h1v1h-1zM18 16h1v1h-1zM20 16h1v1h-1zM14 17h1v1h-1zM21 17h1v1h-1zM30 17h1v1h-1zM14 18h1v1h-1zM16 18h1v1h-1zM31 18h1v1h-1zM17 19h1v1h-1zM28 19h3v1h-3zM15 20h1v1h-1zM27 21h2v1h-2zM28 22h1v1h-1zM14 23h1v1h-1zM17 23h1v1h-1zM17 24h1v1h-1zM23 24h1v1h-1zM28 24h1v1h-1zM20 26h1v1h-1zM19 28h1v1h-1zM22 29h1v1h-1z"/><path class="h-band" d="M26 6h6v1h-6zM24 7h5v1h-5zM21 8h4v1h-4zM19 9h3v1h-3zM18 10h3v1h-3zM16 11h2v1h-2zM14 12h3v1h-3zM13 13h2v1h-2z"/><path class="h-band-deep" d="M23 7h1v1h-1zM25 8h1v1h-1zM22 9h1v1h-1zM17 10h1v1h-1zM15 11h1v1h-1zM18 11h1v1h-1zM12 13h1v1h-1zM15 13h1v1h-1z"/></svg>'

export const SIGN_IN_PAGE_WORDMARK =
  '<svg class="wordmark" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 105 11" width="140" height="15" shape-rendering="crispEdges" role="img" aria-label="Mercury CLI"><title>Mercury CLI</title><path fill="currentColor" d="M0 0h3v1h-3zM12 0h3v1h-3zM16 0h7v1h-7zM24 0h7v1h-7zM37 0h6v1h-6zM46 0h3v1h-3zM53 0h3v1h-3zM57 0h7v1h-7zM68 0h4v1h-4zM76 0h3v1h-3zM84 0h6v1h-6zM93 0h3v1h-3zM101 0h4v1h-4zM1 1h4v1h-4zM10 1h4v1h-4zM17 1h2v1h-2zM22 1h1v1h-1zM25 1h2v1h-2zM30 1h2v1h-2zM36 1h2v1h-2zM42 1h2v1h-2zM47 1h2v1h-2zM54 1h1v1h-1zM58 1h2v1h-2zM63 1h2v1h-2zM69 1h2v1h-2zM76 1h1v1h-1zM83 1h2v1h-2zM89 1h2v1h-2zM94 1h2v1h-2zM102 1h2v1h-2zM1 2h4v1h-4zM10 2h4v1h-4zM17 2h2v1h-2zM25 2h2v1h-2zM30 2h2v1h-2zM35 2h2v1h-2zM43 2h2v1h-2zM47 2h2v1h-2zM54 2h1v1h-1zM58 2h2v1h-2zM63 2h2v1h-2zM70 2h2v1h-2zM75 2h1v1h-1zM82 2h2v1h-2zM90 2h2v1h-2zM94 2h2v1h-2zM102 2h2v1h-2zM1 3h2v1h-2zM4 3h2v1h-2zM9 3h2v1h-2zM12 3h2v1h-2zM17 3h2v1h-2zM25 3h2v1h-2zM30 3h2v1h-2zM35 3h2v1h-2zM47 3h2v1h-2zM54 3h1v1h-1zM58 3h2v1h-2zM63 3h2v1h-2zM70 3h2v1h-2zM75 3h1v1h-1zM82 3h2v1h-2zM94 3h2v1h-2zM102 3h2v1h-2zM1 4h2v1h-2zM4 4h2v1h-2zM9 4h2v1h-2zM12 4h2v1h-2zM17 4h5v1h-5zM25 4h2v1h-2zM30 4h2v1h-2zM35 4h2v1h-2zM47 4h2v1h-2zM54 4h1v1h-1zM58 4h2v1h-2zM63 4h2v1h-2zM71 4h2v1h-2zM74 4h1v1h-1zM82 4h2v1h-2zM94 4h2v1h-2zM102 4h2v1h-2zM1 5h2v1h-2zM5 5h2v1h-2zM8 5h2v1h-2zM12 5h2v1h-2zM17 5h2v1h-2zM25 5h6v1h-6zM35 5h2v1h-2zM47 5h2v1h-2zM54 5h1v1h-1zM58 5h6v1h-6zM72 5h3v1h-3zM82 5h2v1h-2zM94 5h2v1h-2zM102 5h2v1h-2zM1 6h2v1h-2zM5 6h2v1h-2zM8 6h2v1h-2zM12 6h2v1h-2zM17 6h2v1h-2zM25 6h2v1h-2zM28 6h2v1h-2zM35 6h2v1h-2zM47 6h2v1h-2zM54 6h1v1h-1zM58 6h2v1h-2zM61 6h2v1h-2zM72 6h2v1h-2zM82 6h2v1h-2zM94 6h2v1h-2zM102 6h2v1h-2zM1 7h2v1h-2zM6 7h3v1h-3zM12 7h2v1h-2zM17 7h2v1h-2zM25 7h2v1h-2zM29 7h2v1h-2zM35 7h2v1h-2zM47 7h2v1h-2zM54 7h1v1h-1zM58 7h2v1h-2zM62 7h2v1h-2zM72 7h2v1h-2zM82 7h2v1h-2zM94 7h2v1h-2zM102 7h2v1h-2zM1 8h2v1h-2zM6 8h3v1h-3zM12 8h2v1h-2zM17 8h2v1h-2zM25 8h2v1h-2zM30 8h2v1h-2zM35 8h2v1h-2zM43 8h2v1h-2zM47 8h2v1h-2zM54 8h1v1h-1zM58 8h2v1h-2zM63 8h2v1h-2zM72 8h2v1h-2zM82 8h2v1h-2zM90 8h2v1h-2zM94 8h2v1h-2zM102 8h2v1h-2zM1 9h2v1h-2zM7 9h1v1h-1zM12 9h2v1h-2zM17 9h2v1h-2zM22 9h1v1h-1zM25 9h2v1h-2zM31 9h2v1h-2zM36 9h2v1h-2zM42 9h2v1h-2zM47 9h2v1h-2zM53 9h2v1h-2zM58 9h2v1h-2zM64 9h2v1h-2zM72 9h2v1h-2zM83 9h2v1h-2zM89 9h2v1h-2zM94 9h2v1h-2zM99 9h1v1h-1zM102 9h2v1h-2zM0 10h3v1h-3zM7 10h1v1h-1zM12 10h3v1h-3zM16 10h7v1h-7zM24 10h3v1h-3zM31 10h3v1h-3zM37 10h6v1h-6zM48 10h6v1h-6zM57 10h3v1h-3zM64 10h3v1h-3zM71 10h4v1h-4zM84 10h6v1h-6zM93 10h7v1h-7zM101 10h4v1h-4z"/></svg>'

export const SIGN_IN_PAGE_ICONS = {
  check:
    '<svg class="s-ico" viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.2 8.4 6.4 11.6 12.8 4.8"/></svg>',
  cross:
    '<svg class="s-ico" viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5"/></svg>',
  warning:
    '<svg class="s-ico" viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.4 14 13H2L8 2.4Z"/><path d="M8 6.4v2.9"/><circle cx="8" cy="11.2" r=".5" fill="currentColor"/></svg>',
  clock:
    '<svg class="s-ico" viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="5.6"/><path d="M8 4.8V8l2.2 1.4"/></svg>',
  arc:
    '<svg class="s-ico" viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="5.6" stroke-opacity=".35"/><path d="M8 2.4a5.6 5.6 0 0 1 5.6 5.6"/></svg>',
} as const

export const SIGN_IN_PAGE_FAVICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><style>path{stroke:#090D16}circle{stroke:#DD4444}@media (prefers-color-scheme:dark){path{stroke:#EDE8DD}}</style><path d="M4 20 L4 7 L12 15 L20 7 L20 20"/><circle cx="12" cy="4.5" r="1.6"/></svg>'
